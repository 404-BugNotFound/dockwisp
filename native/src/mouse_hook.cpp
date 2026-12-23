#include <windows.h>
#include <UIAutomation.h>
#include <dwmapi.h>
#include <wtsapi32.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <climits>
#include <cmath>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cwctype>
#include <deque>
#include <iostream>
#include <iterator>
#include <map>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <utility>
#include <vector>

namespace {
std::mutex output_mutex;
std::atomic<bool> running{true};
// --dry-run (smoke tests): no input hooks and no system cursor changes.
bool dry_run = false;
DWORD message_thread_id = 0;
HHOOK mouse_hook = nullptr;
HHOOK keyboard_hook = nullptr;
std::atomic<bool> launcher_hotkey_enabled{false};
std::atomic<bool> launcher_hotkey_down{false};
std::atomic<bool> launcher_space_suppressed{false};

// Remote-desktop clients: when one of these owns the foreground window the user
// is typing into the remote machine, so Alt+Space must reach the client (and the
// remote launcher) instead of summoning the local one.
constexpr const wchar_t* kRemoteDesktopProcesses[] = {
    L"mstsc.exe",          L"msrdc.exe",        L"vmconnect.exe",
    L"gameviewer.exe",     L"uuremote.exe",     L"todesk.exe",
    L"todesk_session.exe", L"sunloginclient.exe", L"sunloginremote.exe",
    L"awesun.exe",         L"anydesk.exe",      L"teamviewer.exe",
    L"rustdesk.exe",       L"parsecd.exe",      L"vncviewer.exe",
    L"tvnviewer.exe",
};

bool foreground_is_remote_desktop() {
  const HWND window = GetForegroundWindow();
  if (!window) return false;
  DWORD process_id = 0;
  GetWindowThreadProcessId(window, &process_id);
  if (!process_id) return false;
  const HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, process_id);
  if (!process) return false;
  wchar_t path_buffer[MAX_PATH * 4]{};
  DWORD path_length = static_cast<DWORD>(std::size(path_buffer));
  const bool ok = QueryFullProcessImageNameW(process, 0, path_buffer, &path_length) != FALSE;
  CloseHandle(process);
  if (!ok) return false;
  std::wstring name(path_buffer, path_length);
  const size_t slash = name.find_last_of(L"\\/");
  if (slash != std::wstring::npos) name = name.substr(slash + 1);
  for (auto& character : name) character = static_cast<wchar_t>(towlower(character));
  for (const auto* candidate : kRemoteDesktopProcesses) {
    if (name == candidate) return true;
  }
  return false;
}

// stdout belongs to one writer thread. Every other thread only queues lines,
// so a full pipe (Electron busy, not reading) never blocks a hook, the message
// thread or the sampler. Ordered lines (responses, picks, ends, input events)
// are written in order; eyedropper frames keep only the newest one and are
// written when nothing else waits, so stale frames are dropped.
//
// Input hints (click, mouse, rclick, hotkey) are capped and expire after a few
// seconds so an Electron that was stuck for a while does not replay old input
// when it recovers. Responses and eyedropper events are never dropped.
constexpr size_t kOutputInputLimit = 1024;
constexpr auto kOutputInputMaxAge = std::chrono::seconds(3);

struct OutputEntry {
  std::string line;
  std::chrono::steady_clock::time_point queued_at;
  bool input = false;
};

std::condition_variable output_wake;
std::condition_variable output_done;
std::deque<OutputEntry> output_queue;  // Guarded by output_mutex, as are the fields below.
size_t output_input_count = 0;         // Input entries currently in output_queue.
std::string output_frame;
bool output_closing = false;
bool output_finished = false;
bool output_broken = false;

void enqueue_output(std::string json, bool input) {
  std::lock_guard<std::mutex> lock(output_mutex);
  if (output_broken || output_finished) return;
  if (input) {
    if (output_input_count >= kOutputInputLimit) {
      for (auto entry = output_queue.begin(); entry != output_queue.end(); ++entry) {
        if (entry->input) {
          output_queue.erase(entry);
          --output_input_count;
          break;
        }
      }
    }
    ++output_input_count;
  }
  output_queue.push_back({std::move(json), std::chrono::steady_clock::now(), input});
  output_wake.notify_one();
}

void emit(const std::string& json) { enqueue_output(json, false); }

// click, mouse, rclick and hotkey events.
void emit_input(const std::string& json) { enqueue_output(json, true); }

void emit_frame(std::string json) {
  std::lock_guard<std::mutex> lock(output_mutex);
  if (output_broken || output_finished) return;
  output_frame = std::move(json);
  output_wake.notify_one();
}

void drop_pending_frame() {
  std::lock_guard<std::mutex> lock(output_mutex);
  output_frame.clear();
}

void output_loop() {
  const HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
  std::unique_lock<std::mutex> lock(output_mutex);
  while (true) {
    output_wake.wait(lock, [] { return output_closing || !output_queue.empty() || !output_frame.empty(); });
    // Drop input events that waited too long behind a stuck Electron.
    while (!output_queue.empty() && output_queue.front().input &&
           std::chrono::steady_clock::now() - output_queue.front().queued_at > kOutputInputMaxAge) {
      output_queue.pop_front();
      --output_input_count;
    }
    std::string line;
    if (!output_queue.empty()) {
      line = std::move(output_queue.front().line);
      if (output_queue.front().input) --output_input_count;
      output_queue.pop_front();
    } else if (!output_frame.empty()) {
      line.swap(output_frame);
    } else if (output_closing) {
      break;  // Closing and drained.
    } else {
      continue;  // Only stale input events were queued; wait for fresh output.
    }
    lock.unlock();
    line.push_back('\n');
    bool ok = out != nullptr && out != INVALID_HANDLE_VALUE;
    for (size_t offset = 0; ok && offset < line.size();) {
      DWORD written = 0;
      ok = WriteFile(out, line.data() + offset, static_cast<DWORD>(line.size() - offset), &written, nullptr) &&
           written > 0;
      offset += written;
    }
    lock.lock();
    if (!ok) {
      // The reader is gone; nothing will ever be read again.
      output_broken = true;
      output_queue.clear();
      output_input_count = 0;
      output_frame.clear();
      break;
    }
  }
  output_finished = true;
  output_done.notify_all();
}

// Lets the writer drain what is queued. False when stdout stayed blocked
// past the deadline; the caller then exits without waiting for it.
bool close_output(int timeout_ms) {
  std::unique_lock<std::mutex> lock(output_mutex);
  output_closing = true;
  output_wake.notify_all();
  return output_done.wait_for(lock, std::chrono::milliseconds(timeout_ms), [] { return output_finished; });
}

std::string to_utf8(const std::wstring& value) {
  if (value.empty()) return {};
  const int bytes = WideCharToMultiByte(CP_UTF8, 0, value.data(), static_cast<int>(value.size()),
                                        nullptr, 0, nullptr, nullptr);
  if (bytes <= 0) return {};
  std::string output(static_cast<size_t>(bytes), '\0');
  WideCharToMultiByte(CP_UTF8, 0, value.data(), static_cast<int>(value.size()), output.data(), bytes,
                      nullptr, nullptr);
  return output;
}

std::string json_escape(const std::string& value) {
  std::ostringstream output;
  for (const unsigned char character : value) {
    switch (character) {
      case '"': output << "\\\""; break;
      case '\\': output << "\\\\"; break;
      case '\b': output << "\\b"; break;
      case '\f': output << "\\f"; break;
      case '\n': output << "\\n"; break;
      case '\r': output << "\\r"; break;
      case '\t': output << "\\t"; break;
      default:
        if (character < 0x20) {
          const char* hex = "0123456789abcdef";
          output << "\\u00" << hex[(character >> 4) & 0x0f] << hex[character & 0x0f];
        } else {
          output << static_cast<char>(character);
        }
    }
  }
  return output.str();
}

// Input event builders shared by the hooks and the dry-run output queue test.
void emit_click_event(long x, long y) {
  std::ostringstream stream;
  stream << "{\"type\":\"click\",\"x\":" << x << ",\"y\":" << y << "}";
  emit_input(stream.str());
}

void emit_mouse_event(const char* action, long x, long y, DWORD time, const std::string& process_path,
                      const std::string& title) {
  std::ostringstream stream;
  stream << "{\"type\":\"mouse\",\"button\":\"middle\",\"action\":\"" << action << "\",\"x\":" << x
         << ",\"y\":" << y << ",\"time\":" << time << ",\"process\":\"" << json_escape(process_path)
         << "\",\"title\":\"" << json_escape(title) << "\"}";
  emit_input(stream.str());
}

void emit_rclick_long_event(long x, long y) {
  std::ostringstream stream;
  stream << "{\"type\":\"rclick\",\"action\":\"long\",\"x\":" << x << ",\"y\":" << y << "}";
  emit_input(stream.str());
}

void emit_hotkey_event() { emit_input("{\"type\":\"hotkey\",\"name\":\"launcher\"}"); }

void foreground_context(std::string& process_path, std::string& title) {
  const HWND window = GetForegroundWindow();
  if (!window) return;

  const int title_length = GetWindowTextLengthW(window);
  if (title_length > 0) {
    std::vector<wchar_t> title_buffer(static_cast<size_t>(title_length) + 1);
    GetWindowTextW(window, title_buffer.data(), static_cast<int>(title_buffer.size()));
    title = to_utf8(title_buffer.data());
  }

  DWORD process_id = 0;
  GetWindowThreadProcessId(window, &process_id);
  if (!process_id) return;
  const HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, process_id);
  if (!process) return;
  std::vector<wchar_t> path_buffer(32768);
  DWORD path_length = static_cast<DWORD>(path_buffer.size());
  if (QueryFullProcessImageNameW(process, 0, path_buffer.data(), &path_length)) {
    process_path = to_utf8(std::wstring(path_buffer.data(), path_length));
  }
  CloseHandle(process);
}

void respond(const std::string& id, bool ok, const std::string& fields = "") {
  std::ostringstream stream;
  stream << "{\"type\":\"response\",\"id\":\"" << id << "\",\"ok\":"
         << (ok ? "true" : "false");
  if (!fields.empty()) stream << "," << fields;
  stream << "}";
  emit(stream.str());
}

// ---- clipboard helpers (history monitor) ----
// Same layout as DROPFILES in shlobj_core.h; declared here to avoid the shell headers.
struct DropFilesHeader {
  DWORD files_offset;
  POINT point;
  BOOL non_client;
  BOOL wide;
};

bool open_clipboard_with_retry(HWND owner) {
  for (int attempt = 0; attempt < 10; ++attempt) {
    if (OpenClipboard(owner)) return true;
    Sleep(15);
  }
  return false;
}

std::string process_name_of_window(HWND window) {
  if (!window) return {};
  DWORD process_id = 0;
  GetWindowThreadProcessId(window, &process_id);
  if (!process_id) return {};
  const HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, process_id);
  if (!process) return {};
  std::vector<wchar_t> path_buffer(32768);
  DWORD path_length = static_cast<DWORD>(path_buffer.size());
  std::string result;
  if (QueryFullProcessImageNameW(process, 0, path_buffer.data(), &path_length)) {
    result = to_utf8(std::wstring(path_buffer.data(), path_length));
  }
  CloseHandle(process);
  return result;
}

// Reads a 4-byte DWORD clipboard format; -1 when absent, unreadable or too short.
long long read_dword_format(UINT format) {
  if (!format || !IsClipboardFormatAvailable(format)) return -1;
  HANDLE data = GetClipboardData(format);
  if (!data) return -1;
  if (GlobalSize(data) < sizeof(DWORD)) return -1;
  const void* pointer = GlobalLock(data);
  if (!pointer) return -1;
  const DWORD value = *static_cast<const DWORD*>(pointer);
  GlobalUnlock(data);
  return static_cast<long long>(value);
}

// clipinfo: privacy flags, CF_HDROP paths and the process holding the clipboard
// open (remote-control tools such as Sunlogin can keep it open and break paste).
std::string clipboard_info_json() {
  std::ostringstream fields;
  fields << "\"sequence\":" << GetClipboardSequenceNumber();
  const std::string holder = process_name_of_window(GetOpenClipboardWindow());
  fields << ",\"holder\":\"" << json_escape(holder) << "\"";
  const std::string owner = process_name_of_window(GetClipboardOwner());
  fields << ",\"owner\":\"" << json_escape(owner) << "\"";
  const UINT exclude = RegisterClipboardFormatW(L"ExcludeClipboardContentFromMonitorProcessing");
  const UINT viewer_ignore = RegisterClipboardFormatW(L"Clipboard Viewer Ignore");
  const UINT can_include = RegisterClipboardFormatW(L"CanIncludeInClipboardHistory");
  const UINT can_upload = RegisterClipboardFormatW(L"CanUploadToCloudClipboard");
  fields << ",\"exclude\":" << (exclude && IsClipboardFormatAvailable(exclude) ? "true" : "false");
  fields << ",\"viewerIgnore\":"
         << (viewer_ignore && IsClipboardFormatAvailable(viewer_ignore) ? "true" : "false");
  const bool has_drop = IsClipboardFormatAvailable(CF_HDROP) != FALSE;
  if (!open_clipboard_with_retry(nullptr)) {
    fields << ",\"opened\":false";
    return fields.str();
  }
  fields << ",\"opened\":true";
  fields << ",\"canInclude\":" << read_dword_format(can_include);
  fields << ",\"canUpload\":" << read_dword_format(can_upload);
  fields << ",\"files\":[";
  if (has_drop) {
    HANDLE data = GetClipboardData(CF_HDROP);
    const SIZE_T size = data ? GlobalSize(data) : 0;
    const auto* bytes = data ? static_cast<const unsigned char*>(GlobalLock(data)) : nullptr;
    if (bytes && size >= sizeof(DropFilesHeader)) {
      const auto* header = reinterpret_cast<const DropFilesHeader*>(bytes);
      bool first = true;
      if (header->wide && header->files_offset < size) {
        const auto* cursor = reinterpret_cast<const wchar_t*>(bytes + header->files_offset);
        const auto* end = reinterpret_cast<const wchar_t*>(bytes + size);
        while (cursor < end && *cursor) {
          const wchar_t* start = cursor;
          while (cursor < end && *cursor) ++cursor;
          if (!first) fields << ",";
          first = false;
          fields << "\"" << json_escape(to_utf8(std::wstring(start, cursor))) << "\"";
          ++cursor;
        }
      }
    }
    if (bytes) GlobalUnlock(data);
  }
  fields << "]";
  CloseClipboard();
  return fields.str();
}

// Created on the message thread in main(): clipboard messages sent to the owner
// (WM_DESTROYCLIPBOARD) must be pumped or the sender would block.
HWND clipboard_window = nullptr;

HWND clipboard_owner_window() { return clipboard_window; }

int hex_value(char character) {
  if (character >= '0' && character <= '9') return character - '0';
  if (character >= 'a' && character <= 'f') return character - 'a' + 10;
  if (character >= 'A' && character <= 'F') return character - 'A' + 10;
  return -1;
}

// setfiles <id> <hex utf-8, paths separated by \n> — puts the paths on the
// clipboard as CF_HDROP (Explorer "copy"), so a paste in Explorer copies them.
bool set_clipboard_files(const std::string& hex) {
  if (hex.empty() || hex.size() % 2 != 0) return false;
  std::string utf8;
  utf8.reserve(hex.size() / 2);
  for (size_t index = 0; index < hex.size(); index += 2) {
    const int high = hex_value(hex[index]);
    const int low = hex_value(hex[index + 1]);
    if (high < 0 || low < 0) return false;
    utf8.push_back(static_cast<char>((high << 4) | low));
  }
  const int wide_length = MultiByteToWideChar(CP_UTF8, 0, utf8.data(), static_cast<int>(utf8.size()),
                                              nullptr, 0);
  if (wide_length <= 0) return false;
  std::wstring joined(static_cast<size_t>(wide_length), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, utf8.data(), static_cast<int>(utf8.size()), joined.data(),
                      wide_length);
  std::wstring list;
  size_t start = 0;
  while (start <= joined.size()) {
    size_t end = joined.find(L'\n', start);
    if (end == std::wstring::npos) end = joined.size();
    if (end > start) {
      list.append(joined, start, end - start);
      list.push_back(L'\0');
    }
    start = end + 1;
  }
  if (list.empty() || !clipboard_owner_window()) return false;
  list.push_back(L'\0');
  const SIZE_T bytes = sizeof(DropFilesHeader) + list.size() * sizeof(wchar_t);
  HGLOBAL memory = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, bytes);
  if (!memory) return false;
  auto* pointer = static_cast<unsigned char*>(GlobalLock(memory));
  if (!pointer) {
    GlobalFree(memory);
    return false;
  }
  auto* header = reinterpret_cast<DropFilesHeader*>(pointer);
  header->files_offset = sizeof(DropFilesHeader);
  header->wide = TRUE;
  memcpy(pointer + sizeof(DropFilesHeader), list.data(), list.size() * sizeof(wchar_t));
  GlobalUnlock(memory);
  if (!open_clipboard_with_retry(clipboard_owner_window())) {
    GlobalFree(memory);
    return false;
  }
  EmptyClipboard();
  const bool ok = SetClipboardData(CF_HDROP, memory) != nullptr;
  if (ok) {
    // Ask Explorer for a copy, not a move, when pasting.
    const UINT effect_format = RegisterClipboardFormatW(L"Preferred DropEffect");
    HGLOBAL effect = GlobalAlloc(GMEM_MOVEABLE, sizeof(DWORD));
    if (effect_format && effect) {
      if (auto* value = static_cast<DWORD*>(GlobalLock(effect))) {
        *value = 1;  // DROPEFFECT_COPY
        GlobalUnlock(effect);
        if (!SetClipboardData(effect_format, effect)) GlobalFree(effect);
      } else {
        GlobalFree(effect);
      }
    }
  } else {
    GlobalFree(memory);
  }
  CloseClipboard();
  return ok;
}

// ---- clipboard snapshot (super panel selection capture) ----
// clipsnap <id> save|restore|drop — copies every memory-backed clipboard
// format into this process and puts them back later, so the main process never
// decodes or re-encodes a large image while the user waits for the panel.
struct ClipboardFormatCopy {
  UINT format;
  std::vector<uint8_t> data;
};
std::vector<ClipboardFormatCopy> clipboard_snapshot;
bool clipboard_snapshot_valid = false;
constexpr size_t kClipboardSnapshotLimit = 512u << 20;

// Formats whose handle is a GDI object or private data, not an HGLOBAL; the
// system re-synthesizes CF_BITMAP from the saved DIB.
bool is_handle_format(UINT format) {
  if (format >= 0xC000) {
    // OLE bookkeeping formats point at the source's live data object.
    wchar_t name[64]{};
    if (GetClipboardFormatNameW(format, name, 64) > 0) {
      const std::wstring value(name);
      if (value == L"DataObject" || value == L"Ole Private Data" ||
          value == L"OleClipboardPersistOnFlush") {
        return true;
      }
    }
  }
  return format == CF_BITMAP || format == CF_METAFILEPICT || format == CF_PALETTE ||
         format == CF_ENHMETAFILE || format == CF_OWNERDISPLAY || format == CF_DSPBITMAP ||
         format == CF_DSPMETAFILEPICT || format == CF_DSPENHMETAFILE ||
         (format >= CF_PRIVATEFIRST && format <= CF_PRIVATELAST) ||
         (format >= CF_GDIOBJFIRST && format <= CF_GDIOBJLAST);
}

bool save_clipboard_snapshot(std::string& fields) {
  clipboard_snapshot.clear();
  clipboard_snapshot_valid = false;
  if (!open_clipboard_with_retry(nullptr)) return false;
  std::vector<UINT> formats;
  for (UINT format = EnumClipboardFormats(0); format; format = EnumClipboardFormats(format)) {
    formats.push_back(format);
  }
  const auto has = [&formats](UINT format) {
    return std::find(formats.begin(), formats.end(), format) != formats.end();
  };
  const bool unicode = has(CF_UNICODETEXT);
  const bool dib_v5 = has(CF_DIBV5);
  size_t total = 0;
  for (const UINT format : formats) {
    if (is_handle_format(format)) continue;
    // Synthesized from CF_UNICODETEXT / CF_DIBV5 again on demand.
    if (unicode && (format == CF_TEXT || format == CF_OEMTEXT)) continue;
    if (dib_v5 && format == CF_DIB) continue;
    HANDLE data = GetClipboardData(format);
    if (!data) continue;
    const SIZE_T size = GlobalSize(data);
    if (!size || total + size > kClipboardSnapshotLimit) continue;
    const void* pointer = GlobalLock(data);
    if (!pointer) continue;
    ClipboardFormatCopy copy{format, std::vector<uint8_t>(size)};
    memcpy(copy.data.data(), pointer, size);
    GlobalUnlock(data);
    total += size;
    clipboard_snapshot.push_back(std::move(copy));
  }
  CloseClipboard();
  clipboard_snapshot_valid = true;
  fields = "\"formats\":" + std::to_string(clipboard_snapshot.size()) +
           ",\"bytes\":" + std::to_string(total);
  return true;
}

bool restore_clipboard_snapshot() {
  if (!clipboard_snapshot_valid || !clipboard_owner_window()) return false;
  // On failure the snapshot is kept so the caller can retry.
  if (!open_clipboard_with_retry(clipboard_owner_window())) return false;
  EmptyClipboard();
  for (const auto& copy : clipboard_snapshot) {
    HGLOBAL memory = GlobalAlloc(GMEM_MOVEABLE, copy.data.size());
    if (!memory) continue;
    void* pointer = GlobalLock(memory);
    if (!pointer) {
      GlobalFree(memory);
      continue;
    }
    memcpy(pointer, copy.data.data(), copy.data.size());
    GlobalUnlock(memory);
    if (!SetClipboardData(copy.format, memory)) GlobalFree(memory);
  }
  CloseClipboard();
  clipboard_snapshot.clear();
  clipboard_snapshot_valid = false;
  return true;
}

// Whether any modifier (or Space) is physically held, so a simulated Ctrl+C
// fired from a hotkey like Ctrl+Alt+Space is not seen as Ctrl+Alt+C.
bool hotkey_keys_down() {
  const int keys[] = {VK_CONTROL, VK_MENU, VK_SHIFT, VK_LWIN, VK_RWIN, VK_SPACE};
  for (const int key : keys) {
    if (GetAsyncKeyState(key) & 0x8000) return true;
  }
  return false;
}

bool send_key_chord(WORD virtual_key) {
  INPUT inputs[4]{};
  inputs[0].type = INPUT_KEYBOARD;
  inputs[0].ki.wVk = VK_CONTROL;
  inputs[1].type = INPUT_KEYBOARD;
  inputs[1].ki.wVk = virtual_key;
  inputs[2].type = INPUT_KEYBOARD;
  inputs[2].ki.wVk = virtual_key;
  inputs[2].ki.dwFlags = KEYEVENTF_KEYUP;
  inputs[3].type = INPUT_KEYBOARD;
  inputs[3].ki.wVk = VK_CONTROL;
  inputs[3].ki.dwFlags = KEYEVENTF_KEYUP;
  return SendInput(4, inputs, sizeof(INPUT)) == 4;
}

void focus_window(HWND window) {  if (!window || !IsWindow(window)) return;
  if (IsIconic(window)) ShowWindow(window, SW_RESTORE);
  const HWND foreground = GetForegroundWindow();
  const DWORD foreground_thread = foreground ? GetWindowThreadProcessId(foreground, nullptr) : 0;
  const DWORD target_thread = GetWindowThreadProcessId(window, nullptr);
  const DWORD current_thread = GetCurrentThreadId();
  if (foreground_thread && foreground_thread != current_thread) {
    AttachThreadInput(current_thread, foreground_thread, TRUE);
  }
  if (target_thread && target_thread != current_thread) {
    AttachThreadInput(current_thread, target_thread, TRUE);
  }
  BringWindowToTop(window);
  SetForegroundWindow(window);
  SetActiveWindow(window);
  SetFocus(window);
  if (target_thread && target_thread != current_thread) {
    AttachThreadInput(current_thread, target_thread, FALSE);
  }
  if (foreground_thread && foreground_thread != current_thread) {
    AttachThreadInput(current_thread, foreground_thread, FALSE);
  }
}

// Live check of whether this session is currently displayed over Remote
// Desktop. Unlike the SESSIONNAME environment variable, which a process
// inherits at start, this follows a session that is reconnected between the
// console and RDP while Dockwisp keeps running.
bool is_remote_session() {
  if (GetSystemMetrics(SM_REMOTESESSION)) return true;
  // SM_REMOTESESSION can read 0 for RDP sessions with a remote GPU; the client
  // protocol (2 = RDP) still identifies them.
  USHORT* protocol = nullptr;
  DWORD bytes = 0;
  bool remote = false;
  if (WTSQuerySessionInformationW(WTS_CURRENT_SERVER_HANDLE, WTS_CURRENT_SESSION, WTSClientProtocolType,
                                  reinterpret_cast<LPWSTR*>(&protocol), &bytes) &&
      protocol) {
    remote = bytes >= sizeof(USHORT) && *protocol == 2;
    WTSFreeMemory(protocol);
  }
  return remote;
}

void disable_window_transitions(HWND window) {
  if (!window || !IsWindow(window)) return;
  // Disable the DWM fade-in animation; otherwise a transparent launcher briefly
  // appears semi-transparent when Electron calls show().
  BOOL disabled = TRUE;
  DwmSetWindowAttribute(window, DWMWA_TRANSITIONS_FORCEDISABLED, &disabled, sizeof(disabled));
}

std::string read_selected_text() {
  const HRESULT initialization = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  const bool should_uninitialize = SUCCEEDED(initialization);
  IUIAutomation* automation = nullptr;
  IUIAutomationElement* focused = nullptr;
  IUIAutomationTextPattern* pattern = nullptr;
  IUIAutomationTextRangeArray* ranges = nullptr;
  std::wstring selected;

  if (SUCCEEDED(CoCreateInstance(CLSID_CUIAutomation, nullptr, CLSCTX_INPROC_SERVER,
                                 IID_PPV_ARGS(&automation))) &&
      SUCCEEDED(automation->GetFocusedElement(&focused)) && focused &&
      SUCCEEDED(focused->GetCurrentPatternAs(UIA_TextPatternId, IID_PPV_ARGS(&pattern))) &&
      pattern && SUCCEEDED(pattern->GetSelection(&ranges)) && ranges) {
    int length = 0;
    ranges->get_Length(&length);
    for (int index = 0; index < length; ++index) {
      IUIAutomationTextRange* range = nullptr;
      if (FAILED(ranges->GetElement(index, &range)) || !range) continue;
      BSTR text = nullptr;
      if (SUCCEEDED(range->GetText(-1, &text)) && text) {
        if (!selected.empty()) selected.append(L"\n");
        selected.append(text, SysStringLen(text));
        SysFreeString(text);
      }
      range->Release();
    }
  }

  if (ranges) ranges->Release();
  if (pattern) pattern->Release();
  if (focused) focused->Release();
  if (automation) automation->Release();
  if (should_uninitialize) CoUninitialize();
  return to_utf8(selected);
}

struct WindowRecord {
  HWND hwnd;
  std::string title;
  DWORD pid;
  std::string process;
  bool topmost;
};

BOOL CALLBACK enum_windows_proc(HWND window, LPARAM data) {
  auto* records = reinterpret_cast<std::vector<WindowRecord>*>(data);
  if (records->size() >= 200) return FALSE;
  if (!IsWindowVisible(window)) return TRUE;
  const int title_length = GetWindowTextLengthW(window);
  if (title_length <= 0) return TRUE;
  const LONG_PTR ex_style = GetWindowLongPtrW(window, GWL_EXSTYLE);
  if (ex_style & WS_EX_TOOLWINDOW) return TRUE;

  BOOL cloaked = FALSE;
  if (SUCCEEDED(DwmGetWindowAttribute(window, DWMWA_CLOAKED, &cloaked, sizeof(cloaked))) &&
      cloaked) {
    return TRUE;
  }

  wchar_t class_name[256]{};
  if (GetClassNameW(window, class_name, 256) > 0) {
    const std::wstring name(class_name);
    if (name == L"Progman" || name == L"WorkerW") return TRUE;
  }

  std::vector<wchar_t> title_buffer(static_cast<size_t>(title_length) + 1);
  GetWindowTextW(window, title_buffer.data(), static_cast<int>(title_buffer.size()));

  DWORD process_id = 0;
  GetWindowThreadProcessId(window, &process_id);
  std::string process_path;
  if (process_id) {
    const HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, process_id);
    if (process) {
      std::vector<wchar_t> path_buffer(32768);
      DWORD path_length = static_cast<DWORD>(path_buffer.size());
      if (QueryFullProcessImageNameW(process, 0, path_buffer.data(), &path_length)) {
        process_path = to_utf8(std::wstring(path_buffer.data(), path_length));
      }
      CloseHandle(process);
    }
  }

  records->push_back({window, to_utf8(title_buffer.data()), process_id, process_path,
                      (ex_style & WS_EX_TOPMOST) != 0});
  return TRUE;
}

std::string enumerate_windows_json() {
  std::vector<WindowRecord> records;
  EnumWindows(enum_windows_proc, reinterpret_cast<LPARAM>(&records));
  std::ostringstream stream;
  stream << "\"windows\":[";
  bool first = true;
  for (const auto& record : records) {
    if (!first) stream << ',';
    first = false;
    stream << "{\"hwnd\":\"" << reinterpret_cast<ULONG_PTR>(record.hwnd) << "\",\"title\":\""
           << json_escape(record.title) << "\",\"pid\":" << record.pid << ",\"process\":\""
           << json_escape(record.process) << "\",\"topmost\":" << (record.topmost ? "true" : "false")
           << "}";
  }
  stream << "]";
  return stream.str();
}

struct WindowRectQuery {
  DWORD exclude_pid;
  std::vector<RECT> rects;
};

// Top-level windows in Z order (EnumWindows yields topmost first) for the
// screenshot overlay's "hover a window to select it" behaviour. Rects are the
// DWM visible frame in physical screen pixels.
BOOL CALLBACK enum_window_rects_proc(HWND window, LPARAM data) {
  auto* query = reinterpret_cast<WindowRectQuery*>(data);
  if (query->rects.size() >= 500) return FALSE;
  if (!IsWindowVisible(window) || IsIconic(window)) return TRUE;
  const LONG_PTR ex_style = GetWindowLongPtrW(window, GWL_EXSTYLE);
  if (ex_style & WS_EX_TOOLWINDOW) return TRUE;

  BOOL cloaked = FALSE;
  if (SUCCEEDED(DwmGetWindowAttribute(window, DWMWA_CLOAKED, &cloaked, sizeof(cloaked))) &&
      cloaked) {
    return TRUE;
  }

  wchar_t class_name[256]{};
  if (GetClassNameW(window, class_name, 256) > 0) {
    const std::wstring name(class_name);
    if (name == L"Progman" || name == L"WorkerW") return TRUE;
  }

  DWORD process_id = 0;
  GetWindowThreadProcessId(window, &process_id);
  if (query->exclude_pid && process_id == query->exclude_pid) return TRUE;
  if (process_id == GetCurrentProcessId()) return TRUE;

  RECT rect{};
  if (FAILED(DwmGetWindowAttribute(window, DWMWA_EXTENDED_FRAME_BOUNDS, &rect, sizeof(rect)))) {
    if (!GetWindowRect(window, &rect)) return TRUE;
  }
  if (rect.right - rect.left <= 0 || rect.bottom - rect.top <= 0) return TRUE;
  query->rects.push_back(rect);
  return TRUE;
}

std::string enumerate_window_rects_json(DWORD exclude_pid) {
  WindowRectQuery query{exclude_pid, {}};
  EnumWindows(enum_window_rects_proc, reinterpret_cast<LPARAM>(&query));
  std::ostringstream stream;
  stream << "\"rects\":[";
  bool first = true;
  for (const auto& rect : query.rects) {
    if (!first) stream << ',';
    first = false;
    stream << "{\"x\":" << rect.left << ",\"y\":" << rect.top
           << ",\"width\":" << (rect.right - rect.left)
           << ",\"height\":" << (rect.bottom - rect.top) << "}";
  }
  stream << "]";
  return stream.str();
}

bool send_media_key(WORD virtual_key) {
  INPUT inputs[2]{};
  inputs[0].type = INPUT_KEYBOARD;
  inputs[0].ki.wVk = virtual_key;
  inputs[1].type = INPUT_KEYBOARD;
  inputs[1].ki.wVk = virtual_key;
  inputs[1].ki.dwFlags = KEYEVENTF_KEYUP;
  return SendInput(2, inputs, sizeof(INPUT)) == 2;
}

struct CaptureStats {
  long long blt_ms = 0;
  long long dib_ms = 0;
  long long send_ms = 0;
  bool without_capture_blt = false;
};

long long elapsed_ms(std::chrono::steady_clock::time_point since) {
  return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() -
                                                               since)
      .count();
}

// Pipe names come from the parent process; only accept a plain token so the
// helper never opens an arbitrary path.
bool valid_pipe_name(const std::string& name) {
  if (name.empty() || name.size() > 128) return false;
  for (const char character : name) {
    const bool allowed = (character >= 'a' && character <= 'z') ||
                         (character >= 'A' && character <= 'Z') ||
                         (character >= '0' && character <= '9') || character == '-' ||
                         character == '_';
    if (!allowed) return false;
  }
  return true;
}

HANDLE open_pipe(const std::wstring& path) {
  for (int attempt = 0; attempt < 20; ++attempt) {
    HANDLE pipe = CreateFileW(path.c_str(), GENERIC_WRITE, 0, nullptr, OPEN_EXISTING, 0, nullptr);
    if (pipe != INVALID_HANDLE_VALUE) return pipe;
    if (GetLastError() != ERROR_PIPE_BUSY) return INVALID_HANDLE_VALUE;
    WaitNamedPipeW(path.c_str(), 100);
  }
  return INVALID_HANDLE_VALUE;
}

bool write_all(HANDLE pipe, const uint8_t* data, size_t size) {
  constexpr size_t kChunk = 4u << 20;
  while (size > 0) {
    const DWORD chunk = static_cast<DWORD>(size < kChunk ? size : kChunk);
    DWORD written = 0;
    if (!WriteFile(pipe, data, chunk, &written, nullptr) || written == 0) return false;
    data += written;
    size -= written;
  }
  return true;
}

// Capture a rectangle of the virtual screen (physical pixels) with BitBlt and
// stream it as raw top-down RGBA (width*height*4 bytes) into the named pipe
// `\\.\pipe\<pipe_name>` the parent is listening on. Nothing touches the disk,
// so antivirus scans and disk stalls cannot delay the screenshot. `x`/`y` are
// in the physical coordinate space of Electron's screen.dipToScreenRect.
// CAPTUREBLT includes layered windows.
bool capture_screen_to_pipe(long x, long y, long width, long height, const std::string& pipe_name,
                            CaptureStats& stats, std::string& error) {
  if (width <= 0 || height <= 0) {
    error = "invalid-capture-size";
    return false;
  }
  if (!valid_pipe_name(pipe_name)) {
    error = "invalid-pipe-name";
    return false;
  }
  HDC screen_dc = GetDC(nullptr);
  if (!screen_dc) {
    error = "no-screen-dc";
    return false;
  }
  auto started = std::chrono::steady_clock::now();
  HDC memory_dc = CreateCompatibleDC(screen_dc);
  HBITMAP bitmap = memory_dc ? CreateCompatibleBitmap(screen_dc, width, height) : nullptr;
  bool ok = false;
  std::vector<uint8_t> pixels;
  if (memory_dc && bitmap) {
    HGDIOBJ previous = SelectObject(memory_dc, bitmap);
    // CAPTUREBLT asks GDI to include layered windows, but some RDP display
    // drivers reject that raster operation. Retry plain SRCCOPY before the
    // main process falls back to Chromium capture.
    BOOL copied = BitBlt(memory_dc, 0, 0, width, height, screen_dc, x, y,
                         SRCCOPY | CAPTUREBLT);
    if (!copied && is_remote_session()) {
      copied = BitBlt(memory_dc, 0, 0, width, height, screen_dc, x, y, SRCCOPY);
      stats.without_capture_blt = copied != FALSE;
    }
    if (copied) {
      stats.blt_ms = elapsed_ms(started);
      started = std::chrono::steady_clock::now();
      BITMAPINFO info{};
      info.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
      info.bmiHeader.biWidth = width;
      // Negative height => top-down rows, matching canvas ImageData.
      info.bmiHeader.biHeight = -height;
      info.bmiHeader.biPlanes = 1;
      info.bmiHeader.biBitCount = 32;
      info.bmiHeader.biCompression = BI_RGB;
      const size_t pixel_count = static_cast<size_t>(width) * static_cast<size_t>(height);
      pixels.resize(pixel_count * 4);
      if (GetDIBits(memory_dc, bitmap, 0, static_cast<UINT>(height), pixels.data(), &info,
                    DIB_RGB_COLORS)) {
        // GDI yields BGRX with alpha 0; convert to opaque RGBA for ImageData.
        auto* words = reinterpret_cast<uint32_t*>(pixels.data());
        for (size_t i = 0; i < pixel_count; ++i) {
          const uint32_t value = words[i];
          words[i] = 0xFF000000u | ((value & 0x000000FFu) << 16) | (value & 0x0000FF00u) |
                     ((value & 0x00FF0000u) >> 16);
        }
        stats.dib_ms = elapsed_ms(started);
        ok = true;
      } else {
        error = "getdibits-failed";
      }
    } else {
      error = "bitblt-failed";
    }
    SelectObject(memory_dc, previous);
  } else {
    error = "gdi-alloc-failed";
  }
  if (bitmap) DeleteObject(bitmap);
  if (memory_dc) DeleteDC(memory_dc);
  ReleaseDC(nullptr, screen_dc);
  if (!ok) return false;

  started = std::chrono::steady_clock::now();
  const std::wstring path = L"\\\\.\\pipe\\" + std::wstring(pipe_name.begin(), pipe_name.end());
  HANDLE pipe = open_pipe(path);
  if (pipe == INVALID_HANDLE_VALUE) {
    error = "pipe-open-failed";
    return false;
  }
  ok = write_all(pipe, pixels.data(), pixels.size());
  FlushFileBuffers(pipe);
  CloseHandle(pipe);
  stats.send_ms = elapsed_ms(started);
  if (!ok) error = "pipe-write-failed";
  return ok;
}

// ---- clipboard image (history monitor) ----
// clipimage <id> <maxPixels> <pipe> — reads the clipboard image here instead of
// in the main process. A DIB is streamed as raw top-down BGRA (Electron's
// toBitmap layout); a PNG-only clipboard is streamed as the PNG file. The pipe
// receives a 16-byte header first: "DWCI", kind (1 = BGRA, 2 = PNG), width,
// height (little-endian uint32), then the payload. Images above maxPixels are
// refused before anything is copied. The response carries a 64-bit FNV-1a
// hash of the payload so the main process does not hash megabytes itself.
struct ClipboardImage {
  uint32_t kind = 0;
  uint32_t width = 0;
  uint32_t height = 0;
  std::vector<uint8_t> bytes;
};

uint64_t fnv1a(const uint8_t* data, size_t size) {
  uint64_t hash = 1469598103934665603ull;
  // Word-at-a-time keeps a 48 MB image well under 20 ms.
  size_t index = 0;
  for (; index + 8 <= size; index += 8) {
    uint64_t word;
    memcpy(&word, data + index, 8);
    hash = (hash ^ word) * 1099511628211ull;
  }
  for (; index < size; ++index) hash = (hash ^ data[index]) * 1099511628211ull;
  return hash;
}

uint32_t read_be32(const uint8_t* data) {
  return (static_cast<uint32_t>(data[0]) << 24) | (static_cast<uint32_t>(data[1]) << 16) |
         (static_cast<uint32_t>(data[2]) << 8) | static_cast<uint32_t>(data[3]);
}

// 32-bit uncompressed (or standard BGRA bitfields) DIB copied directly so the
// alpha channel survives; true when handled.
bool copy_dib32(const uint8_t* dib, SIZE_T size, uint64_t max_pixels, ClipboardImage& image,
                std::string& error) {
  if (size < sizeof(BITMAPINFOHEADER)) return false;
  const auto* header = reinterpret_cast<const BITMAPINFOHEADER*>(dib);
  if (header->biBitCount != 32 || header->biWidth <= 0 || header->biHeight == 0) return false;
  size_t offset = header->biSize;
  if (header->biCompression == BI_BITFIELDS) {
    const uint8_t* masks = dib + sizeof(BITMAPINFOHEADER);
    if (header->biSize == sizeof(BITMAPINFOHEADER)) offset += 12;
    if (size < sizeof(BITMAPINFOHEADER) + 12) return false;
    DWORD red, green, blue;
    memcpy(&red, masks, 4);
    memcpy(&green, masks + 4, 4);
    memcpy(&blue, masks + 8, 4);
    if (red != 0x00FF0000u || green != 0x0000FF00u || blue != 0x000000FFu) return false;
  } else if (header->biCompression != BI_RGB) {
    return false;
  }
  offset += static_cast<size_t>(header->biClrUsed) * 4;
  const uint32_t width = static_cast<uint32_t>(header->biWidth);
  const bool bottom_up = header->biHeight > 0;
  const uint32_t height = static_cast<uint32_t>(bottom_up ? header->biHeight : -header->biHeight);
  image.width = width;
  image.height = height;
  if (static_cast<uint64_t>(width) * height > max_pixels) {
    error = "too-large";
    return true;
  }
  const size_t row = static_cast<size_t>(width) * 4;
  if (offset > size || (size - offset) / row < height) return false;
  image.kind = 1;
  image.bytes.resize(row * height);
  for (uint32_t y = 0; y < height; ++y) {
    const uint8_t* source = dib + offset + row * (bottom_up ? height - 1 - y : y);
    memcpy(image.bytes.data() + row * y, source, row);
  }
  // Alpha only counts when the header declares an alpha mask (V4/V5 header);
  // in a plain BI_RGB DIB the fourth byte is reserved, as Chromium treats it.
  bool any_alpha = false;
  if (header->biSize >= 56 && size >= 56) {
    DWORD alpha_mask;
    memcpy(&alpha_mask, dib + 52, 4);
    if (alpha_mask == 0xFF000000u) {
      for (size_t index = 3; index < image.bytes.size(); index += 4) {
        if (image.bytes[index]) {
          any_alpha = true;
          break;
        }
      }
    }
  }
  if (!any_alpha) {
    for (size_t index = 3; index < image.bytes.size(); index += 4) image.bytes[index] = 255;
  }
  return true;
}

// Any other DIB: let GDI convert the synthesized CF_BITMAP to 32-bit BGRA.
bool copy_bitmap(uint64_t max_pixels, ClipboardImage& image, std::string& error) {
  const auto bitmap = static_cast<HBITMAP>(GetClipboardData(CF_BITMAP));
  if (!bitmap) return false;
  BITMAP info{};
  if (!GetObjectW(bitmap, sizeof(info), &info) || info.bmWidth <= 0 || info.bmHeight <= 0) return false;
  image.width = static_cast<uint32_t>(info.bmWidth);
  image.height = static_cast<uint32_t>(info.bmHeight);
  if (static_cast<uint64_t>(image.width) * image.height > max_pixels) {
    error = "too-large";
    return true;
  }
  BITMAPINFO request{};
  request.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
  request.bmiHeader.biWidth = info.bmWidth;
  request.bmiHeader.biHeight = -info.bmHeight;
  request.bmiHeader.biPlanes = 1;
  request.bmiHeader.biBitCount = 32;
  request.bmiHeader.biCompression = BI_RGB;
  image.bytes.resize(static_cast<size_t>(image.width) * image.height * 4);
  HDC dc = GetDC(nullptr);
  const int lines = GetDIBits(dc, bitmap, 0, image.height, image.bytes.data(), &request, DIB_RGB_COLORS);
  ReleaseDC(nullptr, dc);
  if (lines != static_cast<int>(image.height)) return false;
  for (size_t index = 3; index < image.bytes.size(); index += 4) image.bytes[index] = 255;
  image.kind = 1;
  return true;
}

bool read_clipboard_image(uint64_t max_pixels, ClipboardImage& image, std::string& error) {
  if (!open_clipboard_with_retry(nullptr)) {
    error = "clipboard-busy";
    return false;
  }
  bool handled = false;
  // PNG first, like Chromium's clipboard reader: it keeps real alpha, and
  // storing it needs no re-encoding.
  const UINT png_format = RegisterClipboardFormatW(L"PNG");
  if (png_format && IsClipboardFormatAvailable(png_format)) {
    HANDLE data = GetClipboardData(png_format);
    const SIZE_T size = data ? GlobalSize(data) : 0;
    const auto* bytes = data ? static_cast<const uint8_t*>(GlobalLock(data)) : nullptr;
    static const uint8_t kSignature[8] = {0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A};
    if (bytes && size >= 24 && memcmp(bytes, kSignature, 8) == 0) {
      handled = true;
      image.width = read_be32(bytes + 16);
      image.height = read_be32(bytes + 20);
      if (static_cast<uint64_t>(image.width) * image.height > max_pixels) {
        error = "too-large";
      } else {
        image.kind = 2;
        image.bytes.assign(bytes, bytes + size);
      }
    }
    if (bytes) GlobalUnlock(data);
  }
  for (const UINT format : {static_cast<UINT>(CF_DIBV5), static_cast<UINT>(CF_DIB)}) {
    if (handled || !IsClipboardFormatAvailable(format)) continue;
    HANDLE data = GetClipboardData(format);
    const SIZE_T size = data ? GlobalSize(data) : 0;
    const auto* bytes = data ? static_cast<const uint8_t*>(GlobalLock(data)) : nullptr;
    if (bytes) {
      handled = copy_dib32(bytes, size, max_pixels, image, error);
      GlobalUnlock(data);
    }
  }
  if (!handled && IsClipboardFormatAvailable(CF_BITMAP)) handled = copy_bitmap(max_pixels, image, error);
  CloseClipboard();
  if (!handled && error.empty()) error = "no-image";
  return handled && error.empty();
}

bool send_clipboard_image(const std::string& max_value, const std::string& pipe_name, std::string& fields) {
  std::string error;
  uint64_t max_pixels = 0;
  try {
    max_pixels = std::stoull(max_value);
  } catch (...) {
    max_pixels = 0;
  }
  ClipboardImage image;
  if (!max_pixels) error = "invalid-args";
  else if (!valid_pipe_name(pipe_name)) error = "invalid-pipe-name";
  bool ok = error.empty() && read_clipboard_image(max_pixels, image, error);
  std::ostringstream out;
  out << "\"width\":" << image.width << ",\"height\":" << image.height;
  if (ok) {
    char hash[17];
    snprintf(hash, sizeof(hash), "%016llx",
             static_cast<unsigned long long>(fnv1a(image.bytes.data(), image.bytes.size())));
    const std::wstring path = L"\\\\.\\pipe\\" + std::wstring(pipe_name.begin(), pipe_name.end());
    HANDLE pipe = open_pipe(path);
    if (pipe == INVALID_HANDLE_VALUE) {
      ok = false;
      error = "pipe-open-failed";
    } else {
      uint8_t header[16] = {'D', 'W', 'C', 'I'};
      memcpy(header + 4, &image.kind, 4);
      memcpy(header + 8, &image.width, 4);
      memcpy(header + 12, &image.height, 4);
      ok = write_all(pipe, header, sizeof(header)) &&
           write_all(pipe, image.bytes.data(), image.bytes.size());
      FlushFileBuffers(pipe);
      CloseHandle(pipe);
      if (!ok) error = "pipe-write-failed";
    }
    out << ",\"format\":\"" << (image.kind == 2 ? "png" : "bgra") << "\",\"hash\":\"" << hash
        << "\"";
  }
  if (!error.empty()) out << ",\"error\":\"" << error << "\"";
  fields = out.str();
  return ok;
}

// ---------------------------------------------------------------------------
// Eyedropper: the system cursors become a pipette, a sampler thread streams
// the pixels around the cursor as `frame` events (at most ~30 Hz, every 250 ms
// while the cursor rests), and the input hooks take over a few inputs:
// left click picks (Shift+click keeps going), right click or Esc cancels, the
// wheel changes the zoom and the arrow keys nudge the cursor by 1 px (Shift:
// 10 px). Hook callbacks and the session window only set flags, post messages
// to the message thread or request an end; the sampler thread (or the command
// thread for `stop`) restores the cursors and emits the events, and stdout is
// written by its own thread, so a busy Electron never blocks the hooks.
// ---------------------------------------------------------------------------
constexpr UINT kEyedropperMoveMessage = WM_APP + 3;
// Prunes the swallow flags below; lParam is the steady_ms() cutoff.
constexpr UINT kEyedropperResetMessage = WM_APP + 4;
// --dry-run only: an end request made on the message thread, the way the
// hooks and the session window make one (wParam: EyedropperEnd).
constexpr UINT kEyedropperSimulateMessage = WM_APP + 5;
constexpr long long kEyedropperFrameMs = 33;
constexpr long long kEyedropperIdleFrameMs = 250;
// A press the eyedropper swallowed owes its release for at most this long.
// The press that ended the session (eyedropper_end_input_at) is exempt: it
// stays owed until its release or the next session start.
constexpr long long kEyedropperSwallowMs = 10'000;
constexpr int kEyedropperZooms[] = {5, 10, 15};
// System cursor ids (OCR_* in winuser.h, only declared with OEMRESOURCE).
constexpr DWORD kReplacedCursors[] = {32512, 32513, 32514, 32515, 32516, 32642, 32643,
                                      32644, 32645, 32646, 32648, 32649, 32650, 32651};

enum class EyedropperEnd { stop, cancel, picked, timeout, unreadable, session, exit };

const char* eyedropper_end_name(EyedropperEnd reason) {
  switch (reason) {
    case EyedropperEnd::stop: return "stop";
    case EyedropperEnd::cancel: return "cancel";
    case EyedropperEnd::picked: return "picked";
    case EyedropperEnd::timeout: return "timeout";
    case EyedropperEnd::unreadable: return "unreadable";
    case EyedropperEnd::session: return "session";
    case EyedropperEnd::exit: return "exit";
  }
  return "stop";
}

struct EyedropperPick {
  POINT point{};
  bool continuous = false;
};

std::atomic<bool> eyedropper_active{false};
// False once a final pick is queued or an end is requested, so later input
// goes to the system again.
std::atomic<bool> eyedropper_accepting{false};
std::atomic<int> eyedropper_zoom{10};
std::atomic<long long> eyedropper_last_input{0};
std::atomic<long long> eyedropper_timeout_ms{60'000};
std::atomic<bool> eyedropper_cursor_replaced{false};
// Bumped by every start; ties end requests to the session they were made for.
std::atomic<unsigned> eyedropper_generation{0};
// Electron's id for the session, from `eyedropper start`, echoed in every event.
std::atomic<unsigned long long> eyedropper_session{0};
// An end asked for by a hook or the session window, carried out by the
// sampler thread: (generation << 8) | (reason + 1). 0: none.
std::atomic<unsigned long long> eyedropper_end_request{0};
// steady_ms() of the press that ended the session (final click, right click,
// Esc). Its release stays swallowed after the end. 0: the end had no press.
std::atomic<long long> eyedropper_end_input_at{0};
// steady_ms() of the final click. For one double-click interval after it,
// further left presses (and their releases) are swallowed, so a habitual
// double click does not land in the window below. 0: none.
std::atomic<long long> eyedropper_final_click_at{0};
// --dry-run tests only: the sampler reads no pixels (see `start ... hold`).
std::atomic<bool> eyedropper_hold{false};
// Serializes start and finish. Only the command and sampler threads take it,
// never a hook callback or the message thread.
std::mutex eyedropper_lifecycle_mutex;
std::mutex eyedropper_mutex;
std::condition_variable eyedropper_wake;
std::vector<EyedropperPick> eyedropper_picks;  // Guarded by eyedropper_mutex.

long long steady_ms() {
  return std::chrono::duration_cast<std::chrono::milliseconds>(
             std::chrono::steady_clock::now().time_since_epoch())
      .count();
}

int normalize_zoom(int zoom) {
  for (const int candidate : kEyedropperZooms) {
    if (candidate == zoom) return zoom;
  }
  return 10;
}

// Odd sample edge per zoom so one pixel sits exactly in the middle.
int eyedropper_sample_size(int zoom) {
  if (zoom <= 5) return 31;
  if (zoom >= 15) return 11;
  return 15;
}

// Marker file written while the system cursors are replaced. A helper that
// starts and finds it knows the previous one died mid-eyedropper.
std::wstring cursor_marker_path() {
  wchar_t buffer[MAX_PATH + 1]{};
  const DWORD length = GetTempPathW(MAX_PATH + 1, buffer);
  if (length == 0 || length > MAX_PATH) return {};
  return std::wstring(buffer, length) + L"dockwisp-eyedropper-cursor.flag";
}

void restore_system_cursors() {
  SystemParametersInfoW(SPI_SETCURSORS, 0, nullptr, 0);
  const std::wstring marker = cursor_marker_path();
  if (!marker.empty()) DeleteFileW(marker.c_str());
}

void restore_cursors_if_marked() {
  const std::wstring marker = cursor_marker_path();
  if (!marker.empty() && GetFileAttributesW(marker.c_str()) != INVALID_FILE_ATTRIBUTES) {
    restore_system_cursors();
  }
}

float segment_distance(float px, float py, float ax, float ay, float bx, float by) {
  const float dx = bx - ax;
  const float dy = by - ay;
  const float length = dx * dx + dy * dy;
  float t = length > 0 ? ((px - ax) * dx + (py - ay) * dy) / length : 0;
  t = std::clamp(t, 0.0f, 1.0f);
  const float qx = ax + t * dx - px;
  const float qy = ay + t * dy - py;
  return std::sqrt(qx * qx + qy * qy);
}

// A pipette drawn at the system cursor size: white barrel, dark collar and
// bulb, a light halo so it stays visible on dark backgrounds. The hotspot is
// the tip at the lower left.
HCURSOR create_eyedropper_cursor() {
  int size = GetSystemMetricsForDpi(SM_CXCURSOR, GetDpiForSystem());
  if (size < 16 || size > 256) size = 32;
  BITMAPINFO info{};
  info.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
  info.bmiHeader.biWidth = size;
  info.bmiHeader.biHeight = -size;
  info.bmiHeader.biPlanes = 1;
  info.bmiHeader.biBitCount = 32;
  info.bmiHeader.biCompression = BI_RGB;
  void* bits = nullptr;
  HBITMAP color = CreateDIBSection(nullptr, &info, DIB_RGB_COLORS, &bits, nullptr, 0);
  if (!color || !bits) return nullptr;
  std::vector<uint8_t> mask_bits(static_cast<size_t>((size + 15) / 16 * 2) * size, 0);
  HBITMAP mask = CreateBitmap(size, size, 1, 1, mask_bits.data());
  if (!mask) {
    DeleteObject(color);
    return nullptr;
  }
  struct Capsule {
    float ax, ay, bx, by, radius;
  };
  const Capsule barrel{0.15f, 0.85f, 0.60f, 0.40f, 0.075f};
  const Capsule collar{0.50f, 0.31f, 0.69f, 0.50f, 0.05f};
  const Capsule bulb{0.65f, 0.35f, 0.80f, 0.20f, 0.11f};
  constexpr float kOutline = 0.035f;
  constexpr float kHalo = 0.03f;
  auto* pixels = static_cast<uint32_t*>(bits);
  const float scale = static_cast<float>(size);
  auto coverage = [&](const Capsule& shape, float extra, float x, float y) {
    const float distance = segment_distance(x, y, shape.ax, shape.ay, shape.bx, shape.by);
    return std::clamp((shape.radius + extra - distance) * scale + 0.5f, 0.0f, 1.0f);
  };
  for (int py = 0; py < size; ++py) {
    for (int px = 0; px < size; ++px) {
      const float x = (px + 0.5f) / scale;
      const float y = (py + 0.5f) / scale;
      float r = 0, g = 0, b = 0, a = 0;
      auto over = [&](float cr, float cg, float cb, float alpha) {
        const float out = alpha + a * (1 - alpha);
        if (out <= 0) return;
        r = (cr * alpha + r * a * (1 - alpha)) / out;
        g = (cg * alpha + g * a * (1 - alpha)) / out;
        b = (cb * alpha + b * a * (1 - alpha)) / out;
        a = out;
      };
      const float halo = (std::max)({coverage(barrel, kOutline + kHalo, x, y),
                                     coverage(collar, kHalo, x, y), coverage(bulb, kHalo, x, y)});
      over(255, 255, 255, halo * 0.85f);
      const float dark = (std::max)({coverage(barrel, kOutline, x, y), coverage(collar, 0, x, y),
                                     coverage(bulb, 0, x, y)});
      over(29, 31, 39, dark);
      over(255, 255, 255, coverage(barrel, 0, x, y));
      pixels[static_cast<size_t>(py) * size + px] =
          (static_cast<uint32_t>(a * 255 + 0.5f) << 24) | (static_cast<uint32_t>(r + 0.5f) << 16) |
          (static_cast<uint32_t>(g + 0.5f) << 8) | static_cast<uint32_t>(b + 0.5f);
    }
  }
  ICONINFO icon{};
  icon.fIcon = FALSE;
  icon.xHotspot = static_cast<DWORD>(size * 0.08f);
  icon.yHotspot = static_cast<DWORD>(size * 0.92f);
  icon.hbmMask = mask;
  icon.hbmColor = color;
  HCURSOR cursor = CreateIconIndirect(&icon);
  DeleteObject(mask);
  DeleteObject(color);
  return cursor;
}

bool replace_system_cursors() {
  HCURSOR base = create_eyedropper_cursor();
  if (!base) return false;
  const std::wstring marker = cursor_marker_path();
  if (!marker.empty()) {
    HANDLE file = CreateFileW(marker.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS,
                              FILE_ATTRIBUTE_TEMPORARY, nullptr);
    if (file != INVALID_HANDLE_VALUE) CloseHandle(file);
  }
  bool any = false;
  for (const DWORD id : kReplacedCursors) {
    // SetSystemCursor takes ownership of (and destroys) the handle it gets.
    HCURSOR copy = CopyIcon(base);
    if (!copy) continue;
    if (SetSystemCursor(copy, id)) any = true;
    else DestroyCursor(copy);
  }
  DestroyCursor(base);
  if (!any) restore_system_cursors();
  return any;
}

// Screen pixels (physical coordinates) as 0x00RRGGBB, top-down rows.
bool grab_screen_pixels(long x, long y, int width, int height, std::vector<uint32_t>& out) {
  HDC screen_dc = GetDC(nullptr);
  if (!screen_dc) return false;
  HDC memory_dc = CreateCompatibleDC(screen_dc);
  HBITMAP bitmap = memory_dc ? CreateCompatibleBitmap(screen_dc, width, height) : nullptr;
  bool ok = false;
  if (memory_dc && bitmap) {
    HGDIOBJ previous = SelectObject(memory_dc, bitmap);
    BOOL copied = BitBlt(memory_dc, 0, 0, width, height, screen_dc, x, y, SRCCOPY | CAPTUREBLT);
    if (!copied && is_remote_session()) {
      copied = BitBlt(memory_dc, 0, 0, width, height, screen_dc, x, y, SRCCOPY);
    }
    if (copied) {
      BITMAPINFO info{};
      info.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
      info.bmiHeader.biWidth = width;
      info.bmiHeader.biHeight = -height;
      info.bmiHeader.biPlanes = 1;
      info.bmiHeader.biBitCount = 32;
      info.bmiHeader.biCompression = BI_RGB;
      out.resize(static_cast<size_t>(width) * height);
      ok = GetDIBits(memory_dc, bitmap, 0, static_cast<UINT>(height), out.data(), &info,
                     DIB_RGB_COLORS) != 0;
      if (ok) {
        for (auto& value : out) value &= 0x00FFFFFFu;
      }
    }
    SelectObject(memory_dc, previous);
  }
  if (bitmap) DeleteObject(bitmap);
  if (memory_dc) DeleteDC(memory_dc);
  ReleaseDC(nullptr, screen_dc);
  return ok;
}

void append_rgb_fields(std::ostringstream& stream, uint32_t value) {
  stream << ",\"r\":" << ((value >> 16) & 0xFF) << ",\"g\":" << ((value >> 8) & 0xFF)
         << ",\"b\":" << (value & 0xFF);
}

std::string eyedropper_event_head(const char* event) {
  return std::string("{\"type\":\"eyedropper\",\"event\":\"") + event +
         "\",\"session\":" + std::to_string(eyedropper_session.load());
}

std::string eyedropper_pick_json(const EyedropperPick& pick, uint32_t rgb) {
  std::ostringstream stream;
  stream << eyedropper_event_head("pick") << ",\"x\":" << pick.point.x << ",\"y\":" << pick.point.y;
  append_rgb_fields(stream, rgb);
  stream << ",\"continuous\":" << (pick.continuous ? "true" : "false") << "}";
  return stream.str();
}

// Ends the current session: restores the cursors and reports `end`. Runs on
// the command or sampler thread, or on the main thread once the hooks are
// gone; never on the hook thread while hooks are installed. The caller holds
// eyedropper_lifecycle_mutex.
void eyedropper_finish_locked(EyedropperEnd reason) {
  if (!eyedropper_active.exchange(false)) return;
  eyedropper_accepting = false;
  eyedropper_end_request = 0;
  {
    std::lock_guard<std::mutex> lock(eyedropper_mutex);
    eyedropper_picks.clear();
  }
  if (eyedropper_cursor_replaced.exchange(false)) restore_system_cursors();
  drop_pending_frame();
  emit(eyedropper_event_head("end") + ",\"reason\":\"" + eyedropper_end_name(reason) + "\"}");
  // Releases owed for presses older than the one that ended the session are
  // stale now; the ending press keeps its own.
  const long long input_at = eyedropper_end_input_at.exchange(0);
  PostThreadMessageW(message_thread_id, kEyedropperResetMessage, 0,
                     static_cast<LPARAM>(input_at ? input_at : steady_ms()));
  eyedropper_wake.notify_all();
}

void eyedropper_finish(EyedropperEnd reason) {
  std::lock_guard<std::mutex> lifecycle(eyedropper_lifecycle_mutex);
  eyedropper_finish_locked(reason);
}

// Ends the session only if it is still the one `generation` belongs to.
void eyedropper_finish_if(unsigned generation, EyedropperEnd reason) {
  std::lock_guard<std::mutex> lifecycle(eyedropper_lifecycle_mutex);
  if (eyedropper_generation == generation) eyedropper_finish_locked(reason);
}

// For the hook callbacks and the session window (message thread): only sets
// flags and wakes the sampler thread, which finishes the session.
void request_eyedropper_end(EyedropperEnd reason, long long input_at) {
  if (!eyedropper_active) return;
  eyedropper_accepting = false;
  if (input_at) eyedropper_end_input_at = input_at;
  eyedropper_end_request = (static_cast<unsigned long long>(eyedropper_generation.load()) << 8) |
                           (static_cast<unsigned long long>(reason) + 1);
  eyedropper_wake.notify_all();
}

std::string eyedropper_start(int zoom, long long timeout_ms, unsigned long long session) {
  std::lock_guard<std::mutex> lifecycle(eyedropper_lifecycle_mutex);
  // A session Electron no longer tracks (its start timed out) ends first, so
  // every later event carries the new session id.
  const bool already = eyedropper_active;
  if (already) eyedropper_finish_locked(EyedropperEnd::stop);
  eyedropper_generation.fetch_add(1);
  eyedropper_session = session;
  eyedropper_zoom = normalize_zoom(zoom);
  eyedropper_timeout_ms = std::clamp<long long>(timeout_ms, 1'000, 600'000);
  const long long now = steady_ms();
  eyedropper_last_input = now;
  eyedropper_end_request = 0;
  eyedropper_end_input_at = 0;
  eyedropper_final_click_at = 0;
  {
    std::lock_guard<std::mutex> lock(eyedropper_mutex);
    eyedropper_picks.clear();
  }
  PostThreadMessageW(message_thread_id, kEyedropperResetMessage, 0, static_cast<LPARAM>(now));
  const bool cursor = !dry_run && replace_system_cursors();
  eyedropper_cursor_replaced = cursor;
  eyedropper_active = true;
  eyedropper_accepting = true;
  eyedropper_wake.notify_all();
  std::ostringstream fields;
  fields << "\"cursor\":" << (cursor ? "true" : "false") << ",\"dryRun\":"
         << (dry_run ? "true" : "false") << ",\"zoom\":" << eyedropper_zoom.load()
         << ",\"session\":" << session;
  if (already) fields << ",\"already\":true";
  return fields.str();
}

void eyedropper_loop() {
  POINT last{LONG_MIN, LONG_MIN};
  int last_zoom = 0;
  long long last_frame = 0;
  int failures = 0;
  std::vector<uint32_t> pixels;
  while (running) {
    std::vector<EyedropperPick> picks;
    unsigned generation = 0;
    unsigned long long request = 0;
    {
      std::unique_lock<std::mutex> lock(eyedropper_mutex);
      if (!eyedropper_active) {
        last = {LONG_MIN, LONG_MIN};
        failures = 0;
        eyedropper_wake.wait_for(lock, std::chrono::milliseconds(500),
                                 [] { return !running || eyedropper_active.load(); });
        continue;
      }
      eyedropper_wake.wait_for(lock, std::chrono::milliseconds(kEyedropperFrameMs), [] {
        return !running || !eyedropper_active.load() || !eyedropper_picks.empty() ||
               eyedropper_end_request.load() != 0;
      });
      picks.swap(eyedropper_picks);
      generation = eyedropper_generation;
      request = eyedropper_end_request;
    }
    if (!running || !eyedropper_active) continue;

    for (const auto& pick : picks) {
      if (!grab_screen_pixels(pick.point.x, pick.point.y, 1, 1, pixels)) {
        eyedropper_finish_if(generation, EyedropperEnd::unreadable);
        break;
      }
      {
        std::lock_guard<std::mutex> lifecycle(eyedropper_lifecycle_mutex);
        if (eyedropper_generation != generation || !eyedropper_active) break;
        emit(eyedropper_pick_json(pick, pixels[0]));
        if (!pick.continuous) {
          eyedropper_finish_locked(EyedropperEnd::picked);
          break;
        }
      }
    }
    // An end asked for by a hook or the session window, for this session.
    // One left over from an earlier session is dropped.
    if (request) {
      if ((request >> 8) == generation) {
        eyedropper_finish_if(generation, static_cast<EyedropperEnd>((request & 0xFF) - 1));
      } else {
        eyedropper_end_request.compare_exchange_strong(request, 0);
      }
    }
    if (!eyedropper_active) continue;

    const long long now = steady_ms();
    POINT point{};
    if (!GetCursorPos(&point)) {
      // Fails while the session has no input desktop (RDP minimized, locked).
      if (!eyedropper_hold && ++failures >= 3) eyedropper_finish_if(generation, EyedropperEnd::unreadable);
      continue;
    }
    // Cursor movement counts as activity even where the hooks see no input
    // (over elevated windows).
    if (point.x != last.x || point.y != last.y) eyedropper_last_input = now;
    if (now - eyedropper_last_input > eyedropper_timeout_ms) {
      eyedropper_finish_if(generation, EyedropperEnd::timeout);
      continue;
    }
    if (eyedropper_hold) continue;
    const int zoom = eyedropper_zoom;
    const bool changed = point.x != last.x || point.y != last.y || zoom != last_zoom;
    const long long since = now - last_frame;
    if (changed ? since < kEyedropperFrameMs - 3 : since < kEyedropperIdleFrameMs) continue;
    const int size = eyedropper_sample_size(zoom);
    if (!grab_screen_pixels(point.x - size / 2, point.y - size / 2, size, size, pixels)) {
      // Over Remote Desktop the screen is unreadable while the client window
      // is minimized or covered; a few failures in a row end the session.
      if (++failures >= 3) eyedropper_finish_if(generation, EyedropperEnd::unreadable);
      continue;
    }
    failures = 0;
    std::ostringstream stream;
    stream << eyedropper_event_head("frame") << ",\"x\":" << point.x << ",\"y\":" << point.y
           << ",\"zoom\":" << zoom << ",\"size\":" << size;
    append_rgb_fields(stream, pixels[static_cast<size_t>(size / 2) * size + size / 2]);
    static const char* kHex = "0123456789ABCDEF";
    std::string hex;
    hex.reserve(pixels.size() * 6);
    for (const uint32_t value : pixels) {
      for (int shift = 20; shift >= 0; shift -= 4) hex.push_back(kHex[(value >> shift) & 0xF]);
    }
    stream << ",\"pixels\":\"" << hex << "\"}";
    {
      std::lock_guard<std::mutex> lifecycle(eyedropper_lifecycle_mutex);
      // Only the newest frame waits for stdout; an older unsent one is dropped.
      if (eyedropper_generation == generation && eyedropper_active) emit_frame(stream.str());
    }
    last = point;
    last_zoom = zoom;
    last_frame = now;
  }
}

// Message-thread state: releases that belong to a press the eyedropper took,
// keyed by the steady_ms() of that press (0: none). A release that never
// comes (lost over an elevated window, or a hook the system dropped) stops
// being owed after kEyedropperSwallowMs. The press that ended the session
// (eyedropper_end_input_at) sets until_release, so holding it for any length
// of time still swallows its release; the next session start prunes it.
struct SwallowedPress {
  long long pressed_at = 0;
  bool until_release = false;
};
SwallowedPress eyedropper_swallow_left_up;
SwallowedPress eyedropper_swallow_right_up;
SwallowedPress eyedropper_swallowed_keys[256];

bool swallow_owed(const SwallowedPress& press, long long now) {
  if (!press.pressed_at) return false;
  return press.until_release || now - press.pressed_at <= kEyedropperSwallowMs;
}

bool take_swallowed(SwallowedPress& press, long long now) {
  if (!press.pressed_at) return false;
  const bool owed = swallow_owed(press, now);
  press = {};
  return owed;
}

// Message thread: forget owed releases for presses before `cutoff`. Session
// start and end post this so no flag outlives its session.
void eyedropper_reset_swallowed(long long cutoff) {
  auto prune = [cutoff](SwallowedPress& press) {
    if (press.pressed_at && press.pressed_at < cutoff) press = {};
  };
  prune(eyedropper_swallow_left_up);
  prune(eyedropper_swallow_right_up);
  for (auto& key : eyedropper_swallowed_keys) prune(key);
}

// True when the event must be swallowed. `owned` tells the caller to skip the
// other mouse features (long right-press, middle-button and click events).
bool eyedropper_mouse(WPARAM event, const MSLLHOOKSTRUCT* info, bool& owned) {
  owned = false;
  const long long now = steady_ms();
  if (event == WM_LBUTTONUP && take_swallowed(eyedropper_swallow_left_up, now)) {
    owned = true;
    return true;
  }
  if (event == WM_RBUTTONUP && take_swallowed(eyedropper_swallow_right_up, now)) {
    owned = true;
    return true;
  }
  if (event == WM_LBUTTONDOWN && !eyedropper_accepting) {
    // Right after the final click: a second click of a double click still
    // belongs to the eyedropper.
    const long long final_at = eyedropper_final_click_at;
    if (final_at && now - final_at <= static_cast<long long>(GetDoubleClickTime())) {
      eyedropper_swallow_left_up = {now, false};
      owned = true;
      return true;
    }
  }
  if (!eyedropper_accepting) return false;
  // A release whose press the eyedropper did not take (a button already held
  // when the session started) goes on to the normal handling, including a
  // pending long right-press.
  if (event == WM_LBUTTONUP || event == WM_RBUTTONUP) return false;
  owned = true;
  eyedropper_last_input = now;
  switch (event) {
    case WM_LBUTTONDOWN: {
      eyedropper_swallow_left_up = {now, false};
      const bool continuous = (GetAsyncKeyState(VK_SHIFT) & 0x8000) != 0;
      if (!continuous) {
        eyedropper_swallow_left_up.until_release = true;
        eyedropper_accepting = false;
        eyedropper_final_click_at = now;
        // Keeps this press's release owed past the end of the session.
        eyedropper_end_input_at = now;
      }
      {
        std::lock_guard<std::mutex> lock(eyedropper_mutex);
        eyedropper_picks.push_back({info->pt, continuous});
      }
      eyedropper_wake.notify_all();
      return true;
    }
    case WM_RBUTTONDOWN:
      // Right click ends the session; its release is always swallowed, however
      // long the user holds it.
      eyedropper_swallow_right_up = {now, true};
      request_eyedropper_end(EyedropperEnd::cancel, now);
      return true;
    case WM_MOUSEWHEEL: {
      const short delta = static_cast<short>(HIWORD(info->mouseData));
      const int current = eyedropper_zoom;
      int index = 1;
      for (int i = 0; i < 3; ++i) {
        if (kEyedropperZooms[i] == current) index = i;
      }
      index = std::clamp(index + (delta > 0 ? 1 : delta < 0 ? -1 : 0), 0, 2);
      eyedropper_zoom = kEyedropperZooms[index];
      return true;
    }
    default:
      return false;
  }
}

// Only Esc and the arrow keys are taken; modifiers and other keys pass.
bool eyedropper_key(WPARAM event, const KBDLLHOOKSTRUCT* info) {
  const DWORD key = info->vkCode & 0xFF;
  const bool down = event == WM_KEYDOWN || event == WM_SYSKEYDOWN;
  const bool up = event == WM_KEYUP || event == WM_SYSKEYUP;
  const long long now = steady_ms();
  if (up) return take_swallowed(eyedropper_swallowed_keys[key], now);
  if (!down) return false;
  // Auto-repeat of a key whose press was swallowed stays swallowed until its
  // release once the session no longer takes keys (Esc held down, an arrow
  // held past the end). While the session runs, repeats nudge as usual.
  if (!eyedropper_accepting) {
    SwallowedPress& press = eyedropper_swallowed_keys[key];
    if (swallow_owed(press, now)) {
      press.pressed_at = now;
      return true;
    }
    return false;
  }
  eyedropper_last_input = now;
  if (key == VK_ESCAPE) {
    eyedropper_swallowed_keys[key] = {now, true};
    request_eyedropper_end(EyedropperEnd::cancel, now);
    return true;
  }
  int dx = 0;
  int dy = 0;
  if (key == VK_LEFT) dx = -1;
  else if (key == VK_RIGHT) dx = 1;
  else if (key == VK_UP) dy = -1;
  else if (key == VK_DOWN) dy = 1;
  if (!dx && !dy) return false;
  const int step = (GetAsyncKeyState(VK_SHIFT) & 0x8000) ? 10 : 1;
  eyedropper_swallowed_keys[key] = {now, false};
  PostThreadMessageW(message_thread_id, kEyedropperMoveMessage,
                     static_cast<WPARAM>(static_cast<INT_PTR>(dx * step)),
                     static_cast<LPARAM>(dy * step));
  return true;
}

void eyedropper_nudge(WPARAM wparam, LPARAM lparam) {
  if (!eyedropper_active) return;
  POINT point{};
  if (!GetCursorPos(&point)) return;
  SetCursorPos(point.x + static_cast<int>(static_cast<INT_PTR>(wparam)),
               point.y + static_cast<int>(lparam));
}


// ---------------------------------------------------------------------------
// Long right-press opens the super panel. While enabled, a real right button
// press is held back: released before the threshold it is replayed as a normal
// click (so context menus still work), moved beyond a few pixels or combined
// with another button it is replayed as a press and then left alone (drags),
// and held past the threshold it is reported and swallowed together with its
// release. The hook callback, the thread timer and the replay message all run
// on the message thread, so the state below needs no lock.
// ---------------------------------------------------------------------------
constexpr ULONG_PTR kRightReplayMarker = 0x44574B52;  // "DWKR"
constexpr UINT kRightReplayMessage = WM_APP + 2;
constexpr LONG kRightDragThreshold = 8;
std::atomic<UINT> right_long_press_ms{0};
enum class RightPress { idle, pending, fired, passthrough };
RightPress right_state = RightPress::idle;
POINT right_origin{};
UINT_PTR right_timer = 0;
// Replayed MOUSEEVENTF_RIGHTDOWN/UP flags not yet sent. SendInput runs from
// the message loop instead of inside the hook callback.
std::vector<DWORD> right_replay;

void cancel_right_timer() {
  if (right_timer) {
    KillTimer(nullptr, right_timer);
    right_timer = 0;
  }
}

void queue_right_replay(DWORD flags) {
  const bool was_empty = right_replay.empty();
  right_replay.push_back(flags);
  if (was_empty) PostThreadMessageW(message_thread_id, kRightReplayMessage, 0, 0);
}

void flush_right_replay() {
  std::vector<INPUT> inputs;
  for (const DWORD flags : right_replay) {
    INPUT input{};
    input.type = INPUT_MOUSE;
    input.mi.dwFlags = flags;
    input.mi.dwExtraInfo = kRightReplayMarker;
    inputs.push_back(input);
  }
  right_replay.clear();
  if (!inputs.empty()) SendInput(static_cast<UINT>(inputs.size()), inputs.data(), sizeof(INPUT));
}

// pending -> passthrough: give the held-back press to the system.
void release_right_press() {
  cancel_right_timer();
  right_state = RightPress::passthrough;
  queue_right_replay(MOUSEEVENTF_RIGHTDOWN);
}

void CALLBACK right_timer_proc(HWND, UINT, UINT_PTR, DWORD) {
  cancel_right_timer();
  if (right_state != RightPress::pending) return;
  if (right_long_press_ms == 0) {
    release_right_press();
    return;
  }
  right_state = RightPress::fired;
  emit_rclick_long_event(right_origin.x, right_origin.y);
}

// True when the event must be swallowed.
bool handle_right_press(WPARAM event, const MSLLHOOKSTRUCT* info) {
  if (info->dwExtraInfo == kRightReplayMarker) return false;
  switch (event) {
    case WM_RBUTTONDOWN: {
      if (right_state != RightPress::idle) return false;
      const UINT threshold = right_long_press_ms;
      if (threshold == 0 || foreground_is_remote_desktop()) return false;
      right_timer = SetTimer(nullptr, 0, threshold, right_timer_proc);
      if (!right_timer) return false;
      right_state = RightPress::pending;
      right_origin = info->pt;
      return true;
    }
    case WM_RBUTTONUP:
      if (right_state == RightPress::pending) {
        cancel_right_timer();
        right_state = RightPress::idle;
        queue_right_replay(MOUSEEVENTF_RIGHTDOWN);
        queue_right_replay(MOUSEEVENTF_RIGHTUP);
        return true;
      }
      if (right_state == RightPress::fired) {
        right_state = RightPress::idle;
        return true;
      }
      if (right_state == RightPress::passthrough) {
        right_state = RightPress::idle;
        // The replayed press is still queued; keep the release behind it.
        if (!right_replay.empty()) {
          queue_right_replay(MOUSEEVENTF_RIGHTUP);
          return true;
        }
      }
      return false;
    case WM_MOUSEMOVE:
      if (right_state == RightPress::pending &&
          (std::abs(info->pt.x - right_origin.x) > kRightDragThreshold ||
           std::abs(info->pt.y - right_origin.y) > kRightDragThreshold)) {
        release_right_press();
      }
      return false;
    case WM_LBUTTONDOWN:
    case WM_MBUTTONDOWN:
    case WM_XBUTTONDOWN:
    case WM_MOUSEWHEEL:
    case WM_MOUSEHWHEEL:
      if (right_state == RightPress::pending) release_right_press();
      return false;
    default:
      return false;
  }
}

LRESULT CALLBACK mouse_proc(int code, WPARAM event, LPARAM data) {
  if (code == HC_ACTION && event == WM_RBUTTONDOWN &&
      reinterpret_cast<MSLLHOOKSTRUCT*>(data)->dwExtraInfo == kRightReplayMarker) {
    // Our own replay; the original press was already reported as a click.
    return CallNextHookEx(mouse_hook, code, event, data);
  }
  if (code == HC_ACTION) {
    bool owned = false;
    const bool taken = eyedropper_mouse(event, reinterpret_cast<MSLLHOOKSTRUCT*>(data), owned);
    if (owned) {
      if (taken) return 1;
      return CallNextHookEx(mouse_hook, code, event, data);
    }
  }
  bool swallow = false;
  if (code == HC_ACTION) swallow = handle_right_press(event, reinterpret_cast<MSLLHOOKSTRUCT*>(data));
  if (code == HC_ACTION && (event == WM_MBUTTONDOWN || event == WM_MBUTTONUP)) {
    const auto* info = reinterpret_cast<MSLLHOOKSTRUCT*>(data);
    std::string process_path;
    std::string title;
    foreground_context(process_path, title);
    emit_mouse_event(event == WM_MBUTTONDOWN ? "down" : "up", info->pt.x, info->pt.y, info->time,
                     process_path, title);
  } else if (code == HC_ACTION && (event == WM_LBUTTONDOWN || event == WM_RBUTTONDOWN)) {
    // Lets the translation popup close when the user clicks anywhere outside it,
    // even though the popup is shown without taking focus.
    const auto* info = reinterpret_cast<MSLLHOOKSTRUCT*>(data);
    emit_click_event(info->pt.x, info->pt.y);
  }
  if (swallow) return 1;
  return CallNextHookEx(mouse_hook, code, event, data);
}

LRESULT CALLBACK keyboard_proc(int code, WPARAM event, LPARAM data) {
  if (code == HC_ACTION && eyedropper_key(event, reinterpret_cast<KBDLLHOOKSTRUCT*>(data))) {
    return 1;
  }
  if (code == HC_ACTION &&
      (event == WM_KEYDOWN || event == WM_SYSKEYDOWN) &&
      right_state == RightPress::pending) {
    // A keyboard chord while the right button is held is an ordinary combined
    // input gesture, not a long-press summon. Replay the held button down and
    // let both inputs continue normally.
    release_right_press();
  }
  if (code == HC_ACTION && launcher_hotkey_enabled) {
    const auto* info = reinterpret_cast<KBDLLHOOKSTRUCT*>(data);
    const bool is_space = info->vkCode == VK_SPACE;
    const bool is_alt =
        info->vkCode == VK_MENU || info->vkCode == VK_LMENU || info->vkCode == VK_RMENU;
    const bool is_down = event == WM_KEYDOWN || event == WM_SYSKEYDOWN;
    const bool is_up = event == WM_KEYUP || event == WM_SYSKEYUP;
    const bool alt_down = (info->flags & LLKHF_ALTDOWN) != 0 ||
                          (GetAsyncKeyState(VK_MENU) & 0x8000) != 0;
    // Ctrl+Alt+Space belongs to the super panel (a normal global shortcut).
    const bool ctrl_down = (GetAsyncKeyState(VK_CONTROL) & 0x8000) != 0;
    if (is_space && is_down && alt_down && !ctrl_down) {
      // Let a focused remote-desktop client forward the chord to the remote PC.
      if (!launcher_space_suppressed && foreground_is_remote_desktop()) {
        return CallNextHookEx(keyboard_hook, code, event, data);
      }
      launcher_hotkey_down = true;
      launcher_space_suppressed = true;
      return 1;
    }
    if (is_space && is_up && launcher_space_suppressed.exchange(false)) return 1;
    if (is_alt && is_up && launcher_hotkey_down.exchange(false)) {
      emit_hotkey_event();
    }
  }
  return CallNextHookEx(keyboard_hook, code, event, data);
}

// ---------------------------------------------------------------------------
// Window pinning ("always on top") with a click-through border overlay.
// Everything below runs on the main (message) thread: the reader thread
// marshals `topmost` commands through SendMessageW to `pin_controller`, and the
// out-of-context WinEvent callbacks are delivered to the thread that installed
// them, which is also the main thread. So `pinned` needs no lock.
// ---------------------------------------------------------------------------
#ifndef WDA_EXCLUDEFROMCAPTURE
#define WDA_EXCLUDEFROMCAPTURE 0x00000011
#endif

constexpr UINT kTopmostMessage = WM_APP + 1;
constexpr wchar_t kPinBorderClass[] = L"DockwispPinBorder";
constexpr COLORREF kPinBorderColor = RGB(59, 130, 246);
constexpr int kPinBorderThickness = 3;

HWND pin_controller = nullptr;

struct PinEntry {
  HWND border = nullptr;
  bool was_topmost = false;  // Already topmost before we pinned it: do not restore at exit.
  int width = 0;
  int height = 0;
  int thickness = 0;
};

std::map<HWND, PinEntry> pinned;
std::vector<HWINEVENTHOOK> pin_hooks;

struct TopmostRequest {
  HWND target = nullptr;
  bool foreground = false;
  int mode = 0;  // 0 off, 1 on, 2 toggle
  bool ok = false;
  bool topmost = false;
  HWND resolved = nullptr;
  std::string title;
  std::string error;
};

bool window_is_topmost(HWND window) {
  return (GetWindowLongPtrW(window, GWL_EXSTYLE) & WS_EX_TOPMOST) != 0;
}

std::string window_title_utf8(HWND window) {
  const int length = GetWindowTextLengthW(window);
  if (length <= 0) return {};
  std::vector<wchar_t> buffer(static_cast<size_t>(length) + 1);
  GetWindowTextW(window, buffer.data(), static_cast<int>(buffer.size()));
  return to_utf8(buffer.data());
}

bool is_unpinnable_window(HWND window) {
  wchar_t class_name[256]{};
  if (GetClassNameW(window, class_name, 256) <= 0) return false;
  const std::wstring name(class_name);
  return name == L"Progman" || name == L"WorkerW" || name == L"Shell_TrayWnd" ||
         name == L"Shell_SecondaryTrayWnd" || name == kPinBorderClass;
}

bool window_is_cloaked(HWND window) {
  BOOL cloaked = FALSE;
  return SUCCEEDED(DwmGetWindowAttribute(window, DWMWA_CLOAKED, &cloaked, sizeof(cloaked))) &&
         cloaked;
}

void destroy_pin_entry(PinEntry& entry) {
  if (entry.border && IsWindow(entry.border)) DestroyWindow(entry.border);
  entry.border = nullptr;
}

void CALLBACK pin_event_proc(HWINEVENTHOOK, DWORD event, HWND window, LONG object, LONG child,
                             DWORD, DWORD);

void install_pin_hooks() {
  if (!pin_hooks.empty()) return;
  const DWORD ranges[][2] = {
      {EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND},
      {EVENT_SYSTEM_MINIMIZESTART, EVENT_SYSTEM_MINIMIZEEND},
      {EVENT_OBJECT_DESTROY, EVENT_OBJECT_HIDE},  // DESTROY, SHOW, HIDE
      {EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_LOCATIONCHANGE},
      {EVENT_OBJECT_CLOAKED, EVENT_OBJECT_UNCLOAKED},
  };
  for (const auto& range : ranges) {
    const HWINEVENTHOOK hook =
        SetWinEventHook(range[0], range[1], nullptr, pin_event_proc, 0, 0,
                        WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS);
    if (hook) pin_hooks.push_back(hook);
  }
}

void remove_pin_hooks() {
  for (const HWINEVENTHOOK hook : pin_hooks) UnhookWinEvent(hook);
  pin_hooks.clear();
}

// Drop a pin without touching the target's z-order (it was destroyed, or
// someone else already unpinned it).
void forget_pin(HWND target) {
  const auto found = pinned.find(target);
  if (found == pinned.end()) return;
  PinEntry entry = found->second;
  pinned.erase(found);
  destroy_pin_entry(entry);
  if (pinned.empty()) remove_pin_hooks();
}

void hide_pin_border(HWND target) {
  const auto found = pinned.find(target);
  if (found == pinned.end() || !found->second.border) return;
  if (IsWindowVisible(found->second.border)) ShowWindow(found->second.border, SW_HIDE);
}

// Re-fit the border to its target and keep it directly above the target in
// z-order. Only the border is moved; the target's z-order is never touched
// here, so these calls cannot feed back into the target's own events.
void sync_pin(HWND target) {
  const auto found = pinned.find(target);
  if (found == pinned.end()) return;
  if (!IsWindow(target) || !window_is_topmost(target)) {
    forget_pin(target);
    return;
  }
  PinEntry& entry = found->second;
  if (!entry.border) return;
  if (!IsWindowVisible(target) || IsIconic(target) || window_is_cloaked(target)) {
    hide_pin_border(target);
    return;
  }

  RECT frame{};
  if (FAILED(DwmGetWindowAttribute(target, DWMWA_EXTENDED_FRAME_BOUNDS, &frame, sizeof(frame)))) {
    if (!GetWindowRect(target, &frame)) return;
  }
  if (frame.right - frame.left <= 0 || frame.bottom - frame.top <= 0) {
    hide_pin_border(target);
    return;
  }

  // GetDpiForWindow(target) reads 96 for DPI-unaware targets; the border
  // itself is per-monitor aware and reports the DPI of the monitor it sits on.
  UINT dpi = GetDpiForWindow(target);
  const UINT border_dpi = GetDpiForWindow(entry.border);
  if (border_dpi > dpi) dpi = border_dpi;
  if (dpi == 0) dpi = 96;
  const int thickness = (std::max)(1, MulDiv(kPinBorderThickness, static_cast<int>(dpi), 96));

  const int x = frame.left - thickness;
  const int y = frame.top - thickness;
  const int width = frame.right - frame.left + thickness * 2;
  const int height = frame.bottom - frame.top + thickness * 2;

  if (width != entry.width || height != entry.height || thickness != entry.thickness) {
    HRGN outer = CreateRectRgn(0, 0, width, height);
    HRGN inner = CreateRectRgn(thickness, thickness, width - thickness, height - thickness);
    if (outer && inner && CombineRgn(outer, outer, inner, RGN_DIFF) != ERROR) {
      // The system owns the region after a successful SetWindowRgn.
      if (SetWindowRgn(entry.border, outer, FALSE)) outer = nullptr;
    }
    if (outer) DeleteObject(outer);
    if (inner) DeleteObject(inner);
    entry.width = width;
    entry.height = height;
    entry.thickness = thickness;
  }

  UINT flags = SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_NOOWNERZORDER;
  HWND insert_after = HWND_TOPMOST;
  const HWND above_target = GetWindow(target, GW_HWNDPREV);
  if (above_target == entry.border) {
    flags |= SWP_NOZORDER;
  } else if (above_target) {
    // SetWindowPos places the border just below `above_target`, i.e. directly
    // above the target.
    insert_after = above_target;
  }
  SetWindowPos(entry.border, insert_after, x, y, width, height, flags);
  InvalidateRect(entry.border, nullptr, TRUE);
}

void sync_all_pins() {
  std::vector<HWND> targets;
  targets.reserve(pinned.size());
  for (const auto& pair : pinned) targets.push_back(pair.first);
  for (const HWND target : targets) sync_pin(target);
}

void CALLBACK pin_event_proc(HWINEVENTHOOK, DWORD event, HWND window, LONG object, LONG child,
                             DWORD, DWORD) {
  if (event == EVENT_SYSTEM_FOREGROUND) {
    // Activation reorders the topmost band; re-seat every border.
    sync_all_pins();
    return;
  }
  if (object != OBJID_WINDOW || child != CHILDID_SELF || !window) return;
  if (pinned.find(window) == pinned.end()) return;
  switch (event) {
    case EVENT_OBJECT_DESTROY:
      forget_pin(window);
      break;
    case EVENT_SYSTEM_MINIMIZESTART:
    case EVENT_OBJECT_HIDE:
    case EVENT_OBJECT_CLOAKED:
      hide_pin_border(window);
      break;
    default:
      sync_pin(window);
      break;
  }
}

LRESULT CALLBACK pin_border_proc(HWND window, UINT message, WPARAM wparam, LPARAM lparam) {
  switch (message) {
    case WM_NCHITTEST:
      return HTTRANSPARENT;
    case WM_MOUSEACTIVATE:
      return MA_NOACTIVATE;
    case WM_ERASEBKGND: {
      RECT client{};
      GetClientRect(window, &client);
      HBRUSH brush = CreateSolidBrush(kPinBorderColor);
      FillRect(reinterpret_cast<HDC>(wparam), &client, brush);
      DeleteObject(brush);
      return 1;
    }
    case WM_PAINT: {
      PAINTSTRUCT paint{};
      HDC dc = BeginPaint(window, &paint);
      HBRUSH brush = CreateSolidBrush(kPinBorderColor);
      FillRect(dc, &paint.rcPaint, brush);
      DeleteObject(brush);
      EndPaint(window, &paint);
      return 0;
    }
  }
  return DefWindowProcW(window, message, wparam, lparam);
}

HWND create_pin_border() {
  const HWND border = CreateWindowExW(
      WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST,
      kPinBorderClass, L"", WS_POPUP, 0, 0, 0, 0, nullptr, nullptr, GetModuleHandleW(nullptr),
      nullptr);
  if (!border) return nullptr;
  SetLayeredWindowAttributes(border, 0, 255, LWA_ALPHA);
  // Keep the frame out of screenshots (Windows 10 2004+; ignored elsewhere).
  SetWindowDisplayAffinity(border, WDA_EXCLUDEFROMCAPTURE);
  return border;
}

void add_pin(HWND target, bool was_topmost) {
  if (pinned.find(target) == pinned.end()) {
    PinEntry entry;
    entry.border = create_pin_border();
    entry.was_topmost = was_topmost;
    pinned.emplace(target, entry);
    install_pin_hooks();
  }
  sync_pin(target);
}

void handle_topmost(TopmostRequest& request) {
  HWND window = request.foreground ? GetForegroundWindow() : request.target;
  if (window && IsWindow(window)) window = GetAncestor(window, GA_ROOT);
  if (!window || !IsWindow(window)) {
    request.error = "invalid-window";
    return;
  }
  request.resolved = window;
  request.title = window_title_utf8(window);
  const bool current = window_is_topmost(window);
  request.topmost = current;
  if (is_unpinnable_window(window)) {
    request.error = "invalid-window";
    return;
  }
  // SetWindowPos on another thread's window waits for it; a hung target would
  // stall this thread and with it the low-level input hooks.
  if (IsHungAppWindow(window)) {
    request.error = "not-responding";
    return;
  }

  const bool want = request.mode == 2 ? !current : request.mode == 1;
  SetWindowPos(window, want ? HWND_TOPMOST : HWND_NOTOPMOST, 0, 0, 0, 0,
               SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
  const bool after = window_is_topmost(window);
  request.topmost = after;
  if (after != want) {
    // UIPI blocks z-order changes on windows of higher integrity (elevated).
    request.error = "access-denied";
    return;
  }
  if (want) {
    const auto found = pinned.find(window);
    add_pin(window, found != pinned.end() ? found->second.was_topmost : current);
  } else {
    forget_pin(window);
  }
  request.ok = true;
}

// Restore every window pinned by us so nothing stays topmost after Dockwisp
// exits. Async so a hung target cannot delay shutdown.
void unpin_all() {
  for (auto& pair : pinned) {
    if (!pair.second.was_topmost && IsWindow(pair.first)) {
      SetWindowPos(pair.first, HWND_NOTOPMOST, 0, 0, 0, 0,
                   SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS);
    }
    destroy_pin_entry(pair.second);
  }
  pinned.clear();
  remove_pin_hooks();
}

LRESULT CALLBACK pin_controller_proc(HWND window, UINT message, WPARAM wparam, LPARAM lparam) {
  if (message == kTopmostMessage) {
    handle_topmost(*reinterpret_cast<TopmostRequest*>(lparam));
    return 0;
  }
  return DefWindowProcW(window, message, wparam, lparam);
}

HWND create_pin_controller() {
  const HINSTANCE instance = GetModuleHandleW(nullptr);
  WNDCLASSW border_class{};
  border_class.lpfnWndProc = pin_border_proc;
  border_class.hInstance = instance;
  border_class.lpszClassName = kPinBorderClass;
  RegisterClassW(&border_class);

  WNDCLASSW controller_class{};
  controller_class.lpfnWndProc = pin_controller_proc;
  controller_class.hInstance = instance;
  controller_class.lpszClassName = L"DockwispPinController";
  RegisterClassW(&controller_class);
  return CreateWindowExW(0, controller_class.lpszClassName, L"", 0, 0, 0, 0, 0, HWND_MESSAGE,
                         nullptr, instance, nullptr);
}

std::string topmost_fields(const TopmostRequest& request) {
  std::ostringstream fields;
  fields << "\"topmost\":" << (request.topmost ? "true" : "false");
  if (request.resolved) {
    fields << ",\"hwnd\":\"" << reinterpret_cast<ULONG_PTR>(request.resolved) << "\",\"title\":\""
           << json_escape(request.title) << "\"";
  }
  if (!request.error.empty()) fields << ",\"error\":\"" << json_escape(request.error) << "\"";
  return fields.str();
}

void command_loop() {
  std::string line;
  while (running && std::getline(std::cin, line)) {
    std::istringstream input(line);
    std::string command;
    std::string id;
    std::string value;
    input >> command >> id >> value;
    if (command == "seq") {
      respond(id, true, "\"sequence\":" + std::to_string(GetClipboardSequenceNumber()));
    } else if (command == "copy") {
      respond(id, send_key_chord('C'));
    } else if (command == "copyinsert") {
      respond(id, send_key_chord(VK_INSERT));
    } else if (command == "paste") {
      respond(id, send_key_chord('V'));
    } else if (command == "keys") {
      respond(id, true, std::string("\"down\":") + (hotkey_keys_down() ? "true" : "false"));
    } else if (command == "selection") {
      const std::string text = read_selected_text();
      respond(id, true, "\"text\":\"" + json_escape(text) + "\"");
    } else if (command == "windows") {
      respond(id, true, enumerate_windows_json());
    } else if (command == "winrects") {
      // winrects <id> [excludePid] — visible top-level window rects, top to bottom.
      DWORD exclude_pid = 0;
      try {
        if (!value.empty()) exclude_pid = static_cast<DWORD>(std::stoul(value));
      } catch (...) {
        exclude_pid = 0;
      }
      respond(id, true, enumerate_window_rects_json(exclude_pid));
    } else if (command == "media") {
      WORD key = 0;
      if (value == "mute") key = VK_VOLUME_MUTE;
      else if (value == "up") key = VK_VOLUME_UP;
      else if (value == "down") key = VK_VOLUME_DOWN;
      respond(id, key != 0 && send_media_key(key));
    } else if (command == "hotkey") {
      launcher_hotkey_enabled = value == "1";
      if (!launcher_hotkey_enabled) {
        launcher_hotkey_down = false;
        launcher_space_suppressed = false;
      }
      respond(id, true);
    } else if (command == "rclick") {
      // rclick <id> <ms> — long right-press threshold; 0 turns it off.
      UINT threshold = 0;
      try {
        threshold = static_cast<UINT>(std::stoul(value));
      } catch (...) {
        threshold = 0;
      }
      right_long_press_ms = threshold == 0 ? 0 : std::clamp<UINT>(threshold, 1000, 5000);
      respond(id, true);
    } else if (command == "focus") {
      HWND window = nullptr;
      try {
        window = reinterpret_cast<HWND>(static_cast<ULONG_PTR>(std::stoull(value)));
      } catch (...) {
        window = nullptr;
      }
      focus_window(window);
      respond(id, window && IsWindow(window) ? true : false);
    } else if (command == "prepare") {
      HWND window = nullptr;
      try {
        window = reinterpret_cast<HWND>(static_cast<ULONG_PTR>(std::stoull(value)));
      } catch (...) {
        window = nullptr;
      }
      disable_window_transitions(window);
      respond(id, window && IsWindow(window) ? true : false);
    } else if (command == "capture") {
      // capture <id> <x> <y> <width> <height> <pipe> — physical-pixel rect.
      long y = 0;
      long width = 0;
      long height = 0;
      std::string pipe_name;
      input >> y >> width >> height >> pipe_name;
      long x = 0;
      bool parsed = !input.fail();
      try {
        x = std::stol(value);
      } catch (...) {
        parsed = false;
      }
      if (!parsed) {
        respond(id, false, "\"error\":\"invalid-capture-args\"");
      } else {
        CaptureStats stats;
        std::string error;
        if (capture_screen_to_pipe(x, y, width, height, pipe_name, stats, error)) {
          std::ostringstream fields;
          fields << "\"width\":" << width << ",\"height\":" << height
                  << ",\"bltMs\":" << stats.blt_ms << ",\"dibMs\":" << stats.dib_ms
                  << ",\"sendMs\":" << stats.send_ms
                  << ",\"captureMode\":\""
                  << (stats.without_capture_blt ? "srccopy-rdp" : "captureblt") << "\"";
          respond(id, true, fields.str());
        } else {
          respond(id, false, "\"error\":\"" + json_escape(error) + "\"");
        }
      }
    } else if (command == "topmost") {
      // topmost <id> <hwnd|fg> <on|off|toggle>
      std::string mode;
      input >> mode;
      TopmostRequest request;
      bool parsed = true;
      if (mode == "on") request.mode = 1;
      else if (mode == "off") request.mode = 0;
      else if (mode == "toggle") request.mode = 2;
      else parsed = false;
      if (value == "fg") {
        request.foreground = true;
      } else {
        try {
          request.target = reinterpret_cast<HWND>(static_cast<ULONG_PTR>(std::stoull(value)));
        } catch (...) {
          request.target = nullptr;
        }
      }
      if (!parsed) {
        respond(id, false, "\"topmost\":false,\"error\":\"invalid-mode\"");
      } else if (!pin_controller) {
        respond(id, false, "\"topmost\":false,\"error\":\"unavailable\"");
      } else {
        SendMessageW(pin_controller, kTopmostMessage, 0, reinterpret_cast<LPARAM>(&request));
        respond(id, request.ok, topmost_fields(request));
      }
    } else if (command == "clipinfo") {
      respond(id, true, clipboard_info_json());
    } else if (command == "setfiles") {
      respond(id, set_clipboard_files(value));
    } else if (command == "clipimage") {
      // clipimage <id> <maxPixels> <pipe>
      std::string pipe_name;
      input >> pipe_name;
      std::string fields;
      const bool ok = send_clipboard_image(value, pipe_name, fields);
      respond(id, ok, fields);
    } else if (command == "clipsnap") {
      // clipsnap <id> save|restore|drop
      std::string fields;
      if (value == "save") {
        respond(id, save_clipboard_snapshot(fields), fields);
      } else if (value == "restore") {
        respond(id, restore_clipboard_snapshot());
      } else if (value == "drop") {
        clipboard_snapshot.clear();
        clipboard_snapshot.shrink_to_fit();
        clipboard_snapshot_valid = false;
        respond(id, true);
      } else {
        respond(id, false, "\"error\":\"invalid-mode\"");
      }
    } else if (command == "fg") {
      // fg <id> — the current foreground window, so a paste can return to it.
      std::string process_path;
      std::string title;
      foreground_context(process_path, title);
      std::ostringstream fields;
      fields << "\"hwnd\":\"" << reinterpret_cast<ULONG_PTR>(GetForegroundWindow())
             << "\",\"title\":\"" << json_escape(title) << "\",\"process\":\""
             << json_escape(process_path) << "\"";
      respond(id, true, fields.str());
    } else if (command == "remote") {
      respond(id, true, std::string("\"remote\":") + (is_remote_session() ? "true" : "false"));
    } else if (command == "eyedropper") {
      // eyedropper <id> start [zoom] [timeoutMs] [session] | stop [session]
      // `stop` without a session ends whatever runs; with one, only that one.
      if (value == "start") {
        int zoom = 10;
        long long timeout_ms = 60'000;
        unsigned long long session = 0;
        std::string mode;
        input >> zoom >> timeout_ms;
        if (input.fail()) {
          zoom = 10;
          timeout_ms = 60'000;
        } else if (!(input >> session)) {
          session = 0;
        } else {
          input >> mode;
        }
        // `hold` (dry run only): no screen reads, so tests on an unreadable
        // screen still exercise the end paths instead of ending "unreadable".
        eyedropper_hold = dry_run && mode == "hold";
        respond(id, true, eyedropper_start(zoom, timeout_ms, session));
      } else if (value == "stop") {
        unsigned long long session = 0;
        const bool targeted = static_cast<bool>(input >> session);
        {
          std::lock_guard<std::mutex> lifecycle(eyedropper_lifecycle_mutex);
          if (!targeted || eyedropper_session == session) eyedropper_finish_locked(EyedropperEnd::stop);
        }
        respond(id, true);
      } else if (value == "simulate" && dry_run) {
        // eyedropper <id> simulate cancel|session — dry-run tests only.
        std::string what;
        input >> what;
        const bool known = what == "cancel" || what == "session";
        if (known) {
          PostThreadMessageW(message_thread_id, kEyedropperSimulateMessage,
                             static_cast<WPARAM>(what == "cancel" ? EyedropperEnd::cancel : EyedropperEnd::session), 0);
        }
        respond(id, known);
      } else {
        respond(id, false, "\"error\":\"invalid-mode\"");
      }
    } else if (command == "outputtest" && dry_run) {
      // outputtest <id> <click|mouse|rclick|hotkey|pick> <count> [start] —
      // dry-run tests only: enqueue events through the same builders and emit
      // paths as the hooks and the eyedropper sampler.
      const std::string kind = value;
      int count = 0;
      long start = 0;
      input >> count >> start;
      if (count < 1) count = 1;
      bool known = true;
      if (kind == "click") {
        for (int index = 0; index < count; ++index) emit_click_event(start + index, 0);
      } else if (kind == "mouse") {
        for (int index = 0; index < count; ++index) {
          emit_mouse_event("down", start + index, 0, 0, "", "");
        }
      } else if (kind == "rclick") {
        for (int index = 0; index < count; ++index) emit_rclick_long_event(start + index, 0);
      } else if (kind == "hotkey") {
        for (int index = 0; index < count; ++index) emit_hotkey_event();
      } else if (kind == "pick") {
        for (int index = 0; index < count; ++index) {
          EyedropperPick pick{{start + index, 0}, false};
          emit(eyedropper_pick_json(pick, 0x123456));
        }
      } else {
        known = false;
      }
      respond(id, known, known ? "" : "\"error\":\"invalid-kind\"");
    } else if (command == "swallowtest" && dry_run) {
      // swallowtest <id> <pressedAt> <now> <untilRelease> — dry-run tests only.
      long long pressed_at = 0;
      long long now = 0;
      int until_release = 0;
      try {
        pressed_at = std::stoll(value);
      } catch (...) {
        pressed_at = 0;
      }
      input >> now >> until_release;
      const bool owed = swallow_owed({pressed_at, until_release != 0}, now);
      respond(id, true, std::string("\"owed\":") + (owed ? "true" : "false"));
    } else if (command == "ping") {
      respond(id, true);
    } else if (command == "quit") {
      respond(id, true);
      running = false;
      PostThreadMessageW(message_thread_id, WM_QUIT, 0, 0);
      break;
    } else if (!id.empty()) {
      respond(id, false, "\"error\":\"unknown-command\"");
    }
  }
  if (running.exchange(false)) {
    PostThreadMessageW(message_thread_id, WM_QUIT, 0, 0);
  }
}
// A hidden message-only window receives session notifications. Reconnecting
// the session from the console to RDP (or back) does not restart Dockwisp, so
// tell the main process to re-check whether the session is remote.
LRESULT CALLBACK session_window_proc(HWND window, UINT message, WPARAM wparam, LPARAM lparam) {
  if (message == WM_WTSSESSION_CHANGE) {
    // Lock, disconnect or a session switch ends the eyedropper. This runs on
    // the hook thread, so it only asks the sampler thread to end it.
    if (wparam == WTS_CONSOLE_DISCONNECT || wparam == WTS_REMOTE_DISCONNECT ||
        wparam == WTS_SESSION_LOCK || wparam == WTS_SESSION_LOGOFF ||
        wparam == WTS_CONSOLE_CONNECT || wparam == WTS_REMOTE_CONNECT) {
      request_eyedropper_end(EyedropperEnd::session, 0);
    }
    if (wparam == WTS_CONSOLE_CONNECT || wparam == WTS_REMOTE_CONNECT || wparam == WTS_SESSION_UNLOCK) {
      emit("{\"type\":\"session-change\"}");
    }
    return 0;
  }
  return DefWindowProcW(window, message, wparam, lparam);
}

HWND create_session_window() {
  WNDCLASSW window_class{};
  window_class.lpfnWndProc = session_window_proc;
  window_class.hInstance = GetModuleHandleW(nullptr);
  window_class.lpszClassName = L"DockwispSessionWatcher";
  RegisterClassW(&window_class);
  HWND window = CreateWindowExW(0, window_class.lpszClassName, L"", 0, 0, 0, 0, 0, HWND_MESSAGE,
                                nullptr, window_class.hInstance, nullptr);
  if (window && !WTSRegisterSessionNotification(window, NOTIFY_FOR_THIS_SESSION)) {
    DestroyWindow(window);
    window = nullptr;
  }
  return window;
}
}  // namespace

int main(int argc, char** argv) {
  SetConsoleOutputCP(CP_UTF8);
  SetConsoleCP(CP_UTF8);
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  for (int index = 1; index < argc; ++index) {
    if (std::strcmp(argv[index], "--dry-run") == 0) dry_run = true;
    // One-shot cleanup after a helper died with the pipette cursor installed.
    if (std::strcmp(argv[index], "--restore-cursors") == 0) {
      restore_cursors_if_marked();
      return 0;
    }
  }
  // A previous helper may have died while the pipette cursor was installed.
  if (!dry_run) restore_cursors_if_marked();
  message_thread_id = GetCurrentThreadId();
  // Make sure this thread has a message queue before anyone posts to it.
  MSG message{};
  PeekMessageW(&message, nullptr, WM_USER, WM_USER, PM_NOREMOVE);
  std::thread writer(output_loop);
  // Lets queued lines reach Electron, but never waits forever for a reader
  // that stopped reading.
  const auto finish_output = [&writer]() {
    if (close_output(2'000)) {
      writer.join();
      return true;
    }
    writer.detach();
    return false;
  };
  if (!dry_run) {
    mouse_hook = SetWindowsHookExW(WH_MOUSE_LL, mouse_proc, GetModuleHandleW(nullptr), 0);
    keyboard_hook = SetWindowsHookExW(WH_KEYBOARD_LL, keyboard_proc, GetModuleHandleW(nullptr), 0);
    if (!mouse_hook || !keyboard_hook) {
      emit("{\"type\":\"fatal\",\"error\":\"input-hook-install-failed\"}");
      if (mouse_hook) UnhookWindowsHookEx(mouse_hook);
      if (keyboard_hook) UnhookWindowsHookEx(keyboard_hook);
      if (!finish_output()) ExitProcess(2);
      return 2;
    }
  }

  emit(dry_run ? "{\"type\":\"ready\",\"dryRun\":true}" : "{\"type\":\"ready\"}");
  const HWND session_window = create_session_window();
  pin_controller = create_pin_controller();
  clipboard_window = CreateWindowExW(0, L"STATIC", L"DockwispClipboard", 0, 0, 0, 0, 0,
                                     HWND_MESSAGE, nullptr, GetModuleHandleW(nullptr), nullptr);
  std::thread sampler(eyedropper_loop);
  std::thread reader(command_loop);
  while (running && GetMessageW(&message, nullptr, 0, 0) > 0) {
    if (message.hwnd == nullptr && message.message == kRightReplayMessage) {
      flush_right_replay();
      continue;
    }
    if (message.hwnd == nullptr && message.message == kEyedropperMoveMessage) {
      eyedropper_nudge(message.wParam, message.lParam);
      continue;
    }
    if (message.hwnd == nullptr && message.message == kEyedropperResetMessage) {
      eyedropper_reset_swallowed(static_cast<long long>(message.lParam));
      continue;
    }
    if (dry_run && message.hwnd == nullptr && message.message == kEyedropperSimulateMessage) {
      // Dry-run tests: the same end request a hook or the session window makes.
      // Out-of-range values behave like stop, matching eyedropper_end_name.
      const WPARAM value = message.wParam;
      const EyedropperEnd reason =
          value <= static_cast<WPARAM>(EyedropperEnd::exit)
              ? static_cast<EyedropperEnd>(value)
              : EyedropperEnd::stop;
      request_eyedropper_end(reason, steady_ms());
      continue;
    }
    TranslateMessage(&message);
    DispatchMessageW(&message);
  }

  running = false;
  // The hooks go first, so nothing below can stall system input.
  if (mouse_hook) UnhookWindowsHookEx(mouse_hook);
  if (keyboard_hook) UnhookWindowsHookEx(keyboard_hook);
  // stdin closed (Electron gone) or quit: never leave the pipette cursor behind.
  eyedropper_finish(EyedropperEnd::exit);
  eyedropper_wake.notify_all();
  unpin_all();
  if (pin_controller) {
    // Leave the handle value in place: a late SendMessageW from the reader
    // then fails on the destroyed window instead of racing a write.
    DestroyWindow(pin_controller);
  }
  if (session_window) {
    WTSUnRegisterSessionNotification(session_window);
    DestroyWindow(session_window);
  }
  if (clipboard_window) DestroyWindow(clipboard_window);
  if (sampler.joinable()) sampler.join();
  if (reader.joinable()) reader.join();
  // The writer may still be stuck on a full pipe; end without waiting for it.
  if (!finish_output()) ExitProcess(0);
  return 0;
}
