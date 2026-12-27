//! Another program on Windows, for the server here (`local_server.rs`): whether it runs, the command line it was
//! started with, and a hold on its pid. Windows gives the pid of a process that ended to a new one, so the pid a
//! file names may be any program's by now; it can't while a handle to the process is open.

use std::ffi::c_void;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};

const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
const SYNCHRONIZE: u32 = 0x0010_0000;
const WAIT_TIMEOUT: u32 = 258;
/// `ProcessCommandLineInformation`, Windows 8.1 and later.
const PROCESS_COMMAND_LINE_INFORMATION: u32 = 60;

/// `UNICODE_STRING`: `length` is in bytes, and there may be no zero at the end.
#[repr(C)]
struct UnicodeString {
    length: u16,
    maximum_length: u16,
    buffer: *const u16,
}

#[link(name = "kernel32")]
extern "system" {
    fn OpenProcess(access: u32, inherit: i32, process_id: u32) -> *mut c_void;
    fn WaitForSingleObject(handle: *mut c_void, milliseconds: u32) -> u32;
}

#[link(name = "ntdll")]
extern "system" {
    fn NtQueryInformationProcess(
        process: *mut c_void,
        class: u32,
        information: *mut c_void,
        length: u32,
        returned: *mut u32,
    ) -> i32;
}

/// A process that ran when it was opened. While this lives, no other process gets its pid.
pub struct Held(OwnedHandle);

impl Held {
    /// `None` when no process with this pid runs, or it isn't one this account may look at.
    pub fn open(pid: u32) -> Option<Self> {
        // SAFETY: plain numbers in; the handle that comes back is ours to close.
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, 0, pid) };
        if handle.is_null() {
            return None;
        }
        // SAFETY: a handle just opened, which nothing else owns.
        let held = Self(unsafe { OwnedHandle::from_raw_handle(handle) });
        // A process that ended can still be opened while anyone holds a handle to it.
        // SAFETY: the handle above, opened with `SYNCHRONIZE`.
        (unsafe { WaitForSingleObject(handle, 0) } == WAIT_TIMEOUT).then_some(held)
    }

    pub fn command_line(&self) -> Option<String> {
        // The string's header and its text come in one buffer (a command line is at most 32,767 UTF-16 units),
        // made of 8-byte words so the header is aligned.
        let mut buffer = vec![0u64; 8_200];
        let length = std::mem::size_of_val(buffer.as_slice()) as u32;
        let mut returned = 0;
        // SAFETY: a buffer of `length` bytes, and the count the call fills.
        let status = unsafe {
            NtQueryInformationProcess(
                self.0.as_raw_handle(),
                PROCESS_COMMAND_LINE_INFORMATION,
                buffer.as_mut_ptr().cast(),
                length,
                &mut returned,
            )
        };
        if status < 0 {
            return None;
        }
        // SAFETY: on success the buffer starts with the header.
        let text = unsafe { &*buffer.as_ptr().cast::<UnicodeString>() };
        if text.buffer.is_null() {
            return None;
        }
        // SAFETY: the header points at `length` bytes of UTF-16 inside the buffer, which is still alive.
        let units = unsafe { std::slice::from_raw_parts(text.buffer, usize::from(text.length) / 2) };
        Some(String::from_utf16_lossy(units))
    }
}
