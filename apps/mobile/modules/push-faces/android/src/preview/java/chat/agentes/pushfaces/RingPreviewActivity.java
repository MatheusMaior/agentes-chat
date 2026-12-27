package chat.agentes.pushfaces;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;

/**
 * The preview app's links that ring this phone with no server, as a ring's pushes would (ADR 0298). The production
 * build compiles none of this folder (build.gradle).
 *
 * `agentesring://start` rings, `agentesring://over` ends that ring as answered elsewhere, `agentesring://miss` misses
 * it. All take `after` (seconds, 1 to 50, to lock the phone or leave the app first); `start` also `name`, `workspace`,
 * `kind=agent`, `reason` (why that agent calls), `id` (whose saved face: `preview/kit/ring` saves one for
 * `preview-agent`, what an agent has here), `seconds` (how long it rings, up to 45), and `org` and `call`, the ids of a
 * call going on, which Answer then joins and Decline refuses.
 */
public final class RingPreviewActivity extends Activity {
  @Override
  protected void onCreate(Bundle state) {
    super.onCreate(state);
    try {
      if (getIntent().getData() != null)
        startService(new Intent(this, RingPreviewService.class).setData(getIntent().getData()));
    } catch (IllegalStateException e) {
      // The phone was locked before the app had started: the link is opened again.
    }
    finish();
  }
}
