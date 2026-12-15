#include <windows.h>
#include <UIAutomation.h>
#include <dwmapi.h>
#include <wtsapi32.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <cwctype>
#include <iostream>
#include <iterator>
#include <map>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

namespace {
std::mutex output_mutex;
std::atomic<bool> running{true};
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

void emit(const std::string& json) {
  std::lock_guard<std::mutex> lock(output_mutex);
  std::cout << json << std::endl;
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
    if (BitBlt(memory_dc, 0, 0, width, height, screen_dc, x, y, SRCCOPY | CAPTUREBLT)) {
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


LRESULT CALLBACK mouse_proc(int code, WPARAM event, LPARAM data) {
  if (code == HC_ACTION && (event == WM_MBUTTONDOWN || event == WM_MBUTTONUP)) {
    const auto* info = reinterpret_cast<MSLLHOOKSTRUCT*>(data);
    std::string process_path;
    std::string title;
    foreground_context(process_path, title);
    std::ostringstream stream;
    stream << "{\"type\":\"mouse\",\"button\":\"middle\",\"action\":\""
           << (event == WM_MBUTTONDOWN ? "down" : "up") << "\",\"x\":"
           << info->pt.x << ",\"y\":" << info->pt.y << ",\"time\":"
           << info->time << ",\"process\":\"" << json_escape(process_path)
           << "\",\"title\":\"" << json_escape(title) << "\"}";
    emit(stream.str());
  } else if (code == HC_ACTION && (event == WM_LBUTTONDOWN || event == WM_RBUTTONDOWN)) {
    // Lets the translation popup close when the user clicks anywhere outside it,
    // even though the popup is shown without taking focus.
    const auto* info = reinterpret_cast<MSLLHOOKSTRUCT*>(data);
    std::ostringstream stream;
    stream << "{\"type\":\"click\",\"x\":" << info->pt.x << ",\"y\":" << info->pt.y << "}";
    emit(stream.str());
  }
  return CallNextHookEx(mouse_hook, code, event, data);
}

LRESULT CALLBACK keyboard_proc(int code, WPARAM event, LPARAM data) {
  if (code == HC_ACTION && launcher_hotkey_enabled) {
    const auto* info = reinterpret_cast<KBDLLHOOKSTRUCT*>(data);
    const bool is_space = info->vkCode == VK_SPACE;
    const bool is_alt =
        info->vkCode == VK_MENU || info->vkCode == VK_LMENU || info->vkCode == VK_RMENU;
    const bool is_down = event == WM_KEYDOWN || event == WM_SYSKEYDOWN;
    const bool is_up = event == WM_KEYUP || event == WM_SYSKEYUP;
    const bool alt_down = (info->flags & LLKHF_ALTDOWN) != 0 ||
                          (GetAsyncKeyState(VK_MENU) & 0x8000) != 0;
    if (is_space && is_down && alt_down) {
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
      emit("{\"type\":\"hotkey\",\"name\":\"launcher\"}");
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
                 << ",\"sendMs\":" << stats.send_ms;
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
    } else if (command == "remote") {
      respond(id, true, std::string("\"remote\":") + (is_remote_session() ? "true" : "false"));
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

int main() {
  SetConsoleOutputCP(CP_UTF8);
  SetConsoleCP(CP_UTF8);
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  message_thread_id = GetCurrentThreadId();
  mouse_hook = SetWindowsHookExW(WH_MOUSE_LL, mouse_proc, GetModuleHandleW(nullptr), 0);
  keyboard_hook = SetWindowsHookExW(WH_KEYBOARD_LL, keyboard_proc, GetModuleHandleW(nullptr), 0);
  if (!mouse_hook || !keyboard_hook) {
    emit("{\"type\":\"fatal\",\"error\":\"input-hook-install-failed\"}");
    if (mouse_hook) UnhookWindowsHookEx(mouse_hook);
    if (keyboard_hook) UnhookWindowsHookEx(keyboard_hook);
    return 2;
  }

  emit("{\"type\":\"ready\"}");
  const HWND session_window = create_session_window();
  pin_controller = create_pin_controller();
  std::thread reader(command_loop);
  MSG message{};
  while (running && GetMessageW(&message, nullptr, 0, 0) > 0) {
    TranslateMessage(&message);
    DispatchMessageW(&message);
  }

  running = false;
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
  UnhookWindowsHookEx(mouse_hook);
  UnhookWindowsHookEx(keyboard_hook);
  if (reader.joinable()) reader.join();
  return 0;
}
