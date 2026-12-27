//! Whether this computer's processor can run the server here and its agents' work. The app's runner binary does both,
//! and Bun inside it needs SSE4.2 on x64. An old computer lacks it, and so does a virtual machine set to a generic
//! processor type: starting that binary again can't help there.

use std::sync::atomic::{AtomicBool, Ordering::SeqCst};

/// What a setup or a pairing answers there (src/control/local-server.ts `OLD_PROCESSOR`).
pub const OLD_PROCESSOR: &str = "oldProcessor";

/// The binary said it itself (`heard`): true until the app quits, as a processor doesn't change under it.
static REFUSED: AtomicBool = AtomicBool::new(false);

pub fn too_old() -> bool {
    #[cfg(target_arch = "x86_64")]
    let lacks = !std::arch::is_x86_feature_detected!("sse4.2");
    #[cfg(not(target_arch = "x86_64"))]
    let lacks = false;
    lacks || REFUSED.load(SeqCst)
}

/// Bun's own refusal ("error: this CPU is missing SSE4.2 support, which Bun requires.", then exit 134).
fn refusal(text: &str) -> bool {
    text.contains("this CPU is missing") && text.contains("Bun requires")
}

/// Reads what the binary printed; true the first time it refuses this processor.
pub fn heard(text: &str) -> bool {
    refusal(text) && !REFUSED.swap(true, SeqCst)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_bun_s_own_refusal_says_the_processor_is_too_old() {
        assert!(refusal("migrate ended with Some(134) (None): error: this CPU is missing SSE4.2 support, which Bun requires.\n  If this is a VM, enable host CPU passthrough"));
        assert!(refusal("error: this CPU is missing SIMD support that Bun requires."));
        assert!(!refusal("migrate ended with Some(134) (None): out of memory"));
        assert!(!refusal("error: this CPU is missing"));
    }
}
