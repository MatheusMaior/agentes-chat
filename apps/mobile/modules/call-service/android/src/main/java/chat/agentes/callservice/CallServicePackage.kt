package chat.agentes.callservice

import android.app.Application
import android.content.Context
import com.facebook.react.modules.core.ReactChoreographer
import expo.modules.core.interfaces.ApplicationLifecycleListener
import expo.modules.core.interfaces.Package

/**
 * Gives React Native `CallClock` as the application starts: it keeps the first clock it is given for good, and takes
 * Android's own as its code starts, whatever starts it (a screen, a push, a call answered with the app closed).
 */
class CallServicePackage : Package {
  override fun createApplicationLifecycleListeners(context: Context): List<ApplicationLifecycleListener> =
    listOf(object : ApplicationLifecycleListener {
      override fun onCreate(application: Application) = ReactChoreographer.initialize(CallClock)
    })
}
