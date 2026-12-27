package chat.agentes.callaudio

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.Collections

/**
 * Where a call's sound can go and where it is, as the phone itself says (`sound`, and `onSound` while something
 * listens), whether the phone is on a call of its own (`otherCall`, and `onOtherCall`), the screen that goes dark at the
 * ear (`nearEar`), and the app's own short sounds played as the call's (`play`). Which output it goes to is chosen
 * through the call library alone, which owns the call's audio mode: a second owner would fight it.
 */
class CallAudioModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private var stopWatching: (() -> Unit)? = null
  private var stopWatchingCalls: (() -> Unit)? = null
  private var ear: PowerManager.WakeLock? = null
  /** Held until each one ends: the system stops a player nothing holds any more. */
  private val playing = Collections.synchronizedSet(mutableSetOf<MediaPlayer>())

  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()
  private val audio: AudioManager
    get() = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager

  override fun definition() = ModuleDefinition {
    Name("CallAudio")

    Events("onSound", "onOtherCall")

    OnStartObserving("onSound") { watch() }

    OnStopObserving("onSound") { unwatch() }

    OnStartObserving("onOtherCall") { watchCalls() }

    OnStopObserving("onOtherCall") { unwatchCalls() }

    OnDestroy {
      unwatch()
      unwatchCalls()
      nearEar(false)
      synchronized(playing) { playing.toList() }.forEach(::done)
    }

    Function("sound") { sound() }

    Function("otherCall") { isPhoneCall(audio.mode) }

    Function("nearEar") { on: Boolean -> nearEar(on) }

    Function("play") { uri: String, volume: Float -> play(uri, volume) }
  }

  /** What the call library can choose among, one of each kind (it chooses by kind), and the one in use. */
  private fun sound(): Map<String, Any> {
    val audio = audio
    val devices =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) audio.availableCommunicationDevices
      else audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS).toList()
    val found = devices.mapNotNull { d -> kindOf(d.type)?.let { it to d.productName?.toString() } }.toMap()
    // With a wired headset in, the library takes the earpiece away.
    val kinds = if ("headset" in found) found - "earpiece" else found
    val outputs = kinds.map { (kind, name) ->
      if (kind == "bluetooth" && !name.isNullOrBlank()) mapOf("kind" to kind, "name" to name) else mapOf("kind" to kind)
    }
    return mapOf("outputs" to outputs, "now" to now(audio, found.keys))
  }

  private fun now(audio: AudioManager, kinds: Set<String>): String {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      val device = audio.communicationDevice ?: return "speaker"
      // Neither the ear nor the loudspeaker: something the library can't choose (hearing aids, a USB sound card).
      return kindOf(device.type) ?: "headset"
    }
    @Suppress("DEPRECATION")
    return when {
      audio.isBluetoothScoOn -> "bluetooth"
      audio.isSpeakerphoneOn -> "speaker"
      "headset" in kinds -> "headset"
      "earpiece" in kinds -> "earpiece"
      else -> "speaker"
    }
  }

  private fun kindOf(type: Int): String? = when (type) {
    AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> "earpiece"
    AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> "speaker"
    AudioDeviceInfo.TYPE_WIRED_HEADSET,
    AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
    AudioDeviceInfo.TYPE_USB_HEADSET -> "headset"
    AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
    AudioDeviceInfo.TYPE_BLE_HEADSET,
    AudioDeviceInfo.TYPE_BLE_SPEAKER -> "bluetooth"
    else -> null
  }

  private fun watch() {
    if (stopWatching != null) return
    val context = context
    val audio = audio
    // Android takes the call's mode back after some seconds with nothing played or recorded, and from version 12 answers
    // with the ear then, wherever the call was: the last word holds until the mode is the call's again. The listener
    // says it: `getMode` answers as if it were taken back in any moment of silence.
    var calling = true
    // From a phone call's ring on it is the phone's own app that moves the sound.
    val tell = Runnable { if (calling && !isTaken(audio.mode)) sendEvent("onSound", sound()) }
    // The library chooses the new output only after it heard the same news.
    val soon = {
      main.removeCallbacks(tell)
      main.postDelayed(tell, SETTLE_MS)
      Unit
    }
    val devices = object : AudioDeviceCallback() {
      override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>?) = soon()

      override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>?) = soon()
    }
    audio.registerAudioDeviceCallback(devices, main)
    val stopRoute: () -> Unit
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      // Not at once: news of the mode taken back may come just after the ear that follows from it.
      val route = AudioManager.OnCommunicationDeviceChangedListener { main.postDelayed(tell, MODE_FIRST_MS) }
      val mode = AudioManager.OnModeChangedListener {
        calling = it == AudioManager.MODE_IN_COMMUNICATION
        if (calling) soon()
      }
      audio.addOnCommunicationDeviceChangedListener(context.mainExecutor, route)
      audio.addOnModeChangedListener(context.mainExecutor, mode)
      stopRoute = {
        audio.removeOnCommunicationDeviceChangedListener(route)
        audio.removeOnModeChangedListener(mode)
      }
    } else {
      val route = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = soon()
      }
      val news = IntentFilter(AudioManager.ACTION_SCO_AUDIO_STATE_UPDATED)
      news.addAction(AudioManager.ACTION_SPEAKERPHONE_STATE_CHANGED)
      context.registerReceiver(route, news)
      stopRoute = { context.unregisterReceiver(route) }
    }
    stopWatching = {
      stopRoute()
      audio.unregisterAudioDeviceCallback(devices)
      main.removeCallbacks(tell)
    }
  }

  private fun unwatch() {
    stopWatching?.invoke()
    stopWatching = null
  }

  /** Answered, not yet as it rings: only then does the phone's own call take the microphone. */
  private fun isPhoneCall(mode: Int) = mode == AudioManager.MODE_IN_CALL

  private fun isTaken(mode: Int) = isPhoneCall(mode) || mode == AudioManager.MODE_RINGTONE

  @Suppress("DEPRECATION")
  private fun watchCalls() {
    if (stopWatchingCalls != null) return
    val audio = audio
    var on = isPhoneCall(audio.mode)
    val hear = { mode: Int ->
      if (isPhoneCall(mode) != on) {
        on = !on
        sendEvent("onOtherCall", mapOf("on" to on))
      }
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      val listener = AudioManager.OnModeChangedListener { hear(it) }
      audio.addOnModeChangedListener(context.mainExecutor, listener)
      stopWatchingCalls = { audio.removeOnModeChangedListener(listener) }
      return
    }
    // Before version 12 Android says nothing of it, and the whole phone has one loudspeaker switch, which a phone call
    // leaves as it used it: back as it was, on or off, once the phone's own app is done with it.
    var loud = audio.isSpeakerphoneOn
    var taken = false
    val giveBack = Runnable { if (audio.isSpeakerphoneOn != loud) audio.isSpeakerphoneOn = loud }
    val look = object : Runnable {
      override fun run() {
        hear(audio.mode)
        val was = taken
        taken = isTaken(audio.mode)
        if (was && !taken) main.postDelayed(giveBack, SETTLE_MS)
        else if (!taken) loud = audio.isSpeakerphoneOn
        main.postDelayed(this, LOOK_MS)
      }
    }
    main.post(look)
    stopWatchingCalls = {
      main.removeCallbacks(look)
      main.removeCallbacks(giveBack)
    }
  }

  private fun unwatchCalls() {
    stopWatchingCalls?.invoke()
    stopWatchingCalls = null
  }

  private fun nearEar(on: Boolean) {
    if (!on) {
      // Still at the ear, the screen stays dark until it is taken away: the cheek presses nothing.
      ear?.takeIf { it.isHeld }?.release(PowerManager.RELEASE_FLAG_WAIT_FOR_NO_PROXIMITY)
      return
    }
    val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
    if (!power.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) return
    val lock = ear ?: power.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "agentes:ear").also {
      it.setReferenceCounted(false)
      ear = it
    }
    lock.acquire()
  }

  /** As the call's own signalling it goes where the call's voices go; as media it leaves the loudspeaker, at the ear too. */
  private fun play(uri: String, volume: Float): Boolean {
    val player = MediaPlayer()
    playing.add(player)
    return try {
      player.setAudioAttributes(
        AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION_SIGNALLING)
          .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
          .build()
      )
      player.setDataSource(context, Uri.parse(uri))
      player.setVolume(volume, volume)
      player.setOnPreparedListener { it.start() }
      player.setOnCompletionListener(::done)
      player.setOnErrorListener { failed, _, _ ->
        done(failed)
        true
      }
      player.prepareAsync()
      true
    } catch (e: Exception) {
      done(player)
      false
    }
  }

  private fun done(player: MediaPlayer) {
    if (playing.remove(player)) player.release()
  }

  private companion object {
    const val SETTLE_MS = 300L
    const val MODE_FIRST_MS = 100L
    const val LOOK_MS = 1_000L
  }
}
