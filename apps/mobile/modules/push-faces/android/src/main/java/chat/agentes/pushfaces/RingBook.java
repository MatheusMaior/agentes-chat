package chat.agentes.pushfaces;

import java.text.ParseException;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;

/**
 * What an Android phone knows of the calls that ring it, and what each push of one does (ADR 0298, "An Android phone
 * rings by itself"): once per ring, never after its end, whichever of the two comes first. It touches nothing of
 * Android, and is Java, so that `test/ring-book.test.ts` runs it with a JDK alone; `CallRings` does what it says.
 */
public final class RingBook {
  /** How long the server rings someone. */
  static final long RING_MS = 45_000;

  /** A ring stays known this long past its end, for what comes late. */
  static final long KEPT_MS = 60_000;

  /** What a push does here. `APP`: the open app hears it as any push, and rings by itself. */
  public enum Act { AS_TODAY, RING, APP, NOTHING }

  private static final class Ring {
    final long stopAt;
    boolean over;
    /** The system's notification rings for it. */
    boolean shown;

    Ring(long stopAt, boolean over) {
      this.stopAt = stopAt;
      this.over = over;
    }
  }

  private final Map<String, Ring> rings = new LinkedHashMap<>();

  /**
   * @param id the notification's id, which is the ring's own on a push that rings
   * @param line the ring whose place a missed call takes
   * @param ringId the ring a "ring over" names
   * @param inFront the app itself is on screen, unlocked
   */
  synchronized Act push(
      String kind, String id, String endsAt, String line, String ringId, boolean inFront, long now) {
    if ("call_ring_over".equals(kind)) {
      end(ringId, now);
      return Act.NOTHING;
    }
    if ("call_missed".equals(kind)) {
      end(line, now);
      return Act.AS_TODAY;
    }
    // A server that doesn't say when the ring ends pushes it again every few seconds instead.
    if (!"call_incoming".equals(kind) || empty(id) || empty(endsAt)) return Act.AS_TODAY;
    forget(now);
    if (rings.containsKey(id)) return Act.NOTHING;
    rings.put(id, new Ring(stopAt(endsAt, now), false));
    return inFront ? Act.APP : Act.RING;
  }

  /** This phone's clock may be off: a time it reads as past, or as too far, is one ring's length from now. */
  static long stopAt(String endsAt, long now) {
    long left = -1;
    try {
      SimpleDateFormat iso = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.ROOT);
      iso.setTimeZone(TimeZone.getTimeZone("UTC"));
      left = iso.parse(endsAt).getTime() - now;
    } catch (ParseException e) {
      // Not a time: a whole ring.
    }
    return now + (left > 0 && left < RING_MS ? left : RING_MS);
  }

  /** That ring is over here. True when it was going on, so a second press or push of its end does nothing. */
  synchronized boolean end(String id, long now) {
    if (empty(id)) return false;
    forget(now);
    Ring ring = rings.get(id);
    if (ring == null) {
      rings.put(id, new Ring(now + RING_MS, true));
      return false;
    }
    boolean was = up(ring, now);
    ring.over = true;
    ring.shown = false;
    return was;
  }

  synchronized boolean isUp(String id, long now) {
    Ring ring = rings.get(id);
    return ring != null && up(ring, now);
  }

  /** How long it still rings (ms). */
  synchronized long left(String id, long now) {
    Ring ring = rings.get(id);
    return ring != null && up(ring, now) ? ring.stopAt - now : 0;
  }

  /** The system's notification rings for it, or no longer does: the open app's own ring screen took over. */
  synchronized void shown(String id, boolean on) {
    Ring ring = rings.get(id);
    if (ring != null) ring.shown = on && !ring.over;
  }

  /** The app left the screen, and its ring screen's sound with it: these go on as the system's notification. */
  synchronized List<String> goOn(long now) {
    List<String> out = new ArrayList<>();
    for (Map.Entry<String, Ring> e : rings.entrySet())
      if (up(e.getValue(), now) && !e.getValue().shown) out.add(e.getKey());
    return out;
  }

  /** The rings the system's notification rings for now. */
  synchronized List<String> showing(long now) {
    List<String> out = new ArrayList<>();
    for (Map.Entry<String, Ring> e : rings.entrySet())
      if (up(e.getValue(), now) && e.getValue().shown) out.add(e.getKey());
    return out;
  }

  /** Kept through the app's process going away between a ring and its end. */
  synchronized String saved() {
    StringBuilder out = new StringBuilder();
    for (Map.Entry<String, Ring> e : rings.entrySet()) {
      Ring r = e.getValue();
      out.append(e.getKey()).append(' ').append(r.stopAt).append(' ').append(r.over).append(' ').append(r.shown);
      out.append('\n');
    }
    return out.toString();
  }

  static RingBook read(String saved) {
    RingBook book = new RingBook();
    for (String line : saved.split("\n")) {
      String[] parts = line.split(" ");
      if (parts.length != 4) continue;
      try {
        Ring ring = new Ring(Long.parseLong(parts[1]), Boolean.parseBoolean(parts[2]));
        ring.shown = Boolean.parseBoolean(parts[3]);
        book.rings.put(parts[0], ring);
      } catch (NumberFormatException e) {
        // Not ours to read: as if never heard.
      }
    }
    return book;
  }

  /**
   * Whether Android takes the ring in its call style (from Android 12). It throws at one with no full-screen intent, or
   * whose app doesn't ask for full screen in its manifest; asked for and withheld by the person or Google (from Android
   * 14), it takes it as a banner.
   */
  static boolean callStyle(int sdk, boolean asked) {
    return sdk >= 31 && asked;
  }

  private static boolean up(Ring ring, long now) {
    return !ring.over && now < ring.stopAt;
  }

  private static boolean empty(String s) {
    return s == null || s.isEmpty();
  }

  private void forget(long now) {
    // A clock set back leaves none behind for good either.
    rings.values().removeIf(r -> now > r.stopAt + KEPT_MS || r.stopAt > now + RING_MS + KEPT_MS);
  }
}
