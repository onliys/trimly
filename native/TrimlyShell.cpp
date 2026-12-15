// Windows 11 새 우클릭 메뉴(최상단)에 "Trimly로 편집"을 띄우는 셸 확장.
// sparse 패키지(trimly-shell.msix)로 등록되며, 이 DLL은 Trimly.exe와 같은 폴더에 있어야 한다.
#include <windows.h>
#include <shobjidl_core.h>
#include <shlwapi.h>
#include <new>
#include <string>

// {AB7D37C8-C573-44CD-B833-17C83E610FFE}
static const CLSID CLSID_TrimlyEdit = { 0xab7d37c8, 0xc573, 0x44cd, { 0xb8, 0x33, 0x17, 0xc8, 0x3e, 0x61, 0x0f, 0xfe } };

static HMODULE g_module = nullptr;
static LONG g_objects = 0;
static LONG g_locks = 0;

static std::wstring ExePath() {
  wchar_t buf[MAX_PATH * 2];
  DWORD n = GetModuleFileNameW(g_module, buf, ARRAYSIZE(buf));
  if (n == 0 || n >= ARRAYSIZE(buf)) return L"";
  std::wstring p(buf, n);
  size_t slash = p.find_last_of(L'\\');
  if (slash == std::wstring::npos) return L"";
  return p.substr(0, slash + 1) + L"Trimly.exe";
}

class EditCommand final : public IExplorerCommand {
  LONG ref_ = 1;
 public:
  EditCommand() { InterlockedIncrement(&g_objects); }
  ~EditCommand() { InterlockedDecrement(&g_objects); }

  IFACEMETHODIMP QueryInterface(REFIID riid, void** ppv) override {
    if (!ppv) return E_POINTER;
    if (riid == IID_IUnknown || riid == IID_IExplorerCommand) {
      *ppv = static_cast<IExplorerCommand*>(this);
      AddRef();
      return S_OK;
    }
    *ppv = nullptr;
    return E_NOINTERFACE;
  }
  IFACEMETHODIMP_(ULONG) AddRef() override { return InterlockedIncrement(&ref_); }
  IFACEMETHODIMP_(ULONG) Release() override {
    LONG r = InterlockedDecrement(&ref_);
    if (r == 0) delete this;
    return r;
  }

  // 메뉴 이름: Trimly가 선택한 언어로 써 둔 HKCU\Software\Trimly\MenuTitle, 없으면 Windows 표시 언어
  IFACEMETHODIMP GetTitle(IShellItemArray*, LPWSTR* name) override {
    wchar_t buf[256];
    DWORD size = sizeof(buf);
    if (RegGetValueW(HKEY_CURRENT_USER, L"Software\\Trimly", L"MenuTitle", RRF_RT_REG_SZ, nullptr, buf, &size) == ERROR_SUCCESS && buf[0])
      return SHStrDupW(buf, name);
    bool ko = PRIMARYLANGID(GetUserDefaultUILanguage()) == LANG_KOREAN;
    return SHStrDupW(ko ? L"Trimly로 편집" : L"Edit with Trimly", name);
  }
  IFACEMETHODIMP GetIcon(IShellItemArray*, LPWSTR* icon) override {
    std::wstring exe = ExePath();
    if (exe.empty()) { *icon = nullptr; return E_FAIL; }
    return SHStrDupW((exe + L",0").c_str(), icon);
  }
  IFACEMETHODIMP GetToolTip(IShellItemArray*, LPWSTR* tip) override { *tip = nullptr; return E_NOTIMPL; }
  IFACEMETHODIMP GetCanonicalName(GUID* guid) override { *guid = CLSID_TrimlyEdit; return S_OK; }
  IFACEMETHODIMP GetState(IShellItemArray* items, BOOL, EXPCMDSTATE* state) override {
    DWORD count = 0;
    if (items) items->GetCount(&count);
    *state = count == 1 ? ECS_ENABLED : ECS_HIDDEN;  // 파일 하나를 골랐을 때만
    return S_OK;
  }
  IFACEMETHODIMP Invoke(IShellItemArray* items, IBindCtx*) override {
    if (!items) return E_INVALIDARG;
    IShellItem* item = nullptr;
    HRESULT hr = items->GetItemAt(0, &item);
    if (FAILED(hr)) return hr;
    LPWSTR file = nullptr;
    hr = item->GetDisplayName(SIGDN_FILESYSPATH, &file);
    item->Release();
    if (FAILED(hr)) return hr;

    std::wstring exe = ExePath();
    std::wstring cmd = L"\"" + exe + L"\" \"" + file + L"\"";
    CoTaskMemFree(file);

    STARTUPINFOW si = { sizeof(si) };
    PROCESS_INFORMATION pi = {};
    if (!CreateProcessW(exe.c_str(), &cmd[0], nullptr, nullptr, FALSE, 0, nullptr, nullptr, &si, &pi))
      return HRESULT_FROM_WIN32(GetLastError());
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    return S_OK;
  }
  IFACEMETHODIMP GetFlags(EXPCMDFLAGS* flags) override { *flags = ECF_DEFAULT; return S_OK; }
  IFACEMETHODIMP EnumSubCommands(IEnumExplorerCommand** e) override { *e = nullptr; return E_NOTIMPL; }
};

class Factory final : public IClassFactory {
 public:
  IFACEMETHODIMP QueryInterface(REFIID riid, void** ppv) override {
    if (!ppv) return E_POINTER;
    if (riid == IID_IUnknown || riid == IID_IClassFactory) {
      *ppv = static_cast<IClassFactory*>(this);
      return S_OK;
    }
    *ppv = nullptr;
    return E_NOINTERFACE;
  }
  IFACEMETHODIMP_(ULONG) AddRef() override { return 2; }   // 정적 객체
  IFACEMETHODIMP_(ULONG) Release() override { return 1; }
  IFACEMETHODIMP CreateInstance(IUnknown* outer, REFIID riid, void** ppv) override {
    if (!ppv) return E_POINTER;
    *ppv = nullptr;
    if (outer) return CLASS_E_NOAGGREGATION;
    EditCommand* c = new (std::nothrow) EditCommand();
    if (!c) return E_OUTOFMEMORY;
    HRESULT hr = c->QueryInterface(riid, ppv);
    c->Release();
    return hr;
  }
  IFACEMETHODIMP LockServer(BOOL lock) override {
    if (lock) InterlockedIncrement(&g_locks); else InterlockedDecrement(&g_locks);
    return S_OK;
  }
};

static Factory g_factory;

BOOL APIENTRY DllMain(HMODULE mod, DWORD reason, LPVOID) {
  if (reason == DLL_PROCESS_ATTACH) {
    g_module = mod;
    DisableThreadLibraryCalls(mod);
  }
  return TRUE;
}

STDAPI DllGetClassObject(REFCLSID clsid, REFIID riid, void** ppv) {
  if (!ppv) return E_POINTER;
  *ppv = nullptr;
  if (clsid != CLSID_TrimlyEdit) return CLASS_E_CLASSNOTAVAILABLE;
  return g_factory.QueryInterface(riid, ppv);
}

STDAPI DllCanUnloadNow() { return (g_objects == 0 && g_locks == 0) ? S_OK : S_FALSE; }
