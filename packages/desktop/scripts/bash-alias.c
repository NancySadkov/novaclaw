#include <windows.h>
#include <wchar.h>

static const wchar_t *after_program_name(const wchar_t *line)
{
    if (*line == L'"') {
        line++;
        while (*line && *line != L'"') line++;
        if (*line == L'"') line++;
    } else {
        while (*line && *line != L' ' && *line != L'\t') line++;
    }
    while (*line == L' ' || *line == L'\t') line++;
    return line;
}

int wmain(void)
{
    wchar_t busybox[MAX_PATH + 16];
    DWORD length = GetModuleFileNameW(NULL, busybox, MAX_PATH);
    if (length == 0 || length >= MAX_PATH) return 126;
    wchar_t *slash = wcsrchr(busybox, L'\\');
    if (!slash) return 126;
    wcscpy(slash + 1, L"busybox.exe");

    const wchar_t *rest = after_program_name(GetCommandLineW());
    size_t size = wcslen(busybox) + wcslen(rest) + 16;
    wchar_t *command = HeapAlloc(GetProcessHeap(), 0, size * sizeof(wchar_t));
    if (!command) return 126;
    wcscpy(command, L"\"");
    wcscat(command, busybox);
    wcscat(command, L"\" sh");
    if (*rest) {
        wcscat(command, L" ");
        wcscat(command, rest);
    }

    STARTUPINFOW startup;
    ZeroMemory(&startup, sizeof(startup));
    startup.cb = sizeof(startup);
    PROCESS_INFORMATION process;
    if (!CreateProcessW(busybox, command, NULL, NULL, TRUE, 0, NULL, NULL, &startup, &process)) return 127;
    WaitForSingleObject(process.hProcess, INFINITE);
    DWORD code = 1;
    GetExitCodeProcess(process.hProcess, &code);
    CloseHandle(process.hThread);
    CloseHandle(process.hProcess);
    return (int)code;
}
