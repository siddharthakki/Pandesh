; Pandesh — Upgrade-Safe Shutdown (Inno Setup 6.7.3 Pascal Script)
; Included by pandesh-desktop.iss and pandesh-smoke.iss.
;
; Implements upgrade-safe shutdown:
; 1. Detects running processes executing from the target install directory ({app}).
; 2. Requests graceful shutdown of Electron via --shutdown-for-upgrade.
; 3. Requests authenticated shutdown of child Core process via POST /v1/core/shutdown.
; 4. Waits for verified process termination with bounded timeout.
; 5. If files remain locked, identifies actual blocking processes without killing unrelated node.exe.
; 6. Offers Retry and Cancel (never ignores file-lock failures).

[Code]
type
  TProcessEntry32 = record
    dwSize: DWORD;
    cntUsage: DWORD;
    th32ProcessID: DWORD;
    th32DefaultHeapID: UINT_PTR;
    th32ModuleID: DWORD;
    cntThreads: DWORD;
    th32ParentProcessID: DWORD;
    pcPriClassBase: Longint;
    dwFlags: DWORD;
    szExeFile: array[0..259] of WideChar;
  end;

function CreateToolhelp32Snapshot(dwFlags, th32ProcessID: DWORD): THandle;
  external 'CreateToolhelp32Snapshot@kernel32.dll stdcall';
function Process32First(hSnapshot: THandle; var lppe: TProcessEntry32): BOOL;
  external 'Process32FirstW@kernel32.dll stdcall';
function Process32Next(hSnapshot: THandle; var lppe: TProcessEntry32): BOOL;
  external 'Process32NextW@kernel32.dll stdcall';
function CloseHandle(hObject: THandle): BOOL;
  external 'CloseHandle@kernel32.dll stdcall';
function OpenProcess(dwDesiredAccess: DWORD; bInheritHandle: BOOL; dwProcessId: DWORD): THandle;
  external 'OpenProcess@kernel32.dll stdcall';
function QueryFullProcessImageName(hProcess: THandle; dwFlags: DWORD; lpExeName: String; var lpdwSize: DWORD): BOOL;
  external 'QueryFullProcessImageNameW@kernel32.dll stdcall';

function GetProcessPath(Pid: DWORD): String;
var
  hProcess: THandle;
  Size: DWORD;
  Buf: String;
begin
  Result := '';
  hProcess := OpenProcess($1000, False, Pid); // PROCESS_QUERY_LIMITED_INFORMATION = $1000
  if hProcess <> 0 then
  begin
    Size := 1024;
    SetLength(Buf, Size);
    if QueryFullProcessImageName(hProcess, 0, Buf, Size) then
    begin
      Result := Copy(Buf, 1, Size);
    end;
    CloseHandle(hProcess);
  end;
end;

function WideCharArrayToString(const Arr: array of WideChar): String;
var
  I: Integer;
begin
  Result := '';
  for I := 0 to 259 do
  begin
    if Arr[I] = #0 then Break;
    Result := Result + Arr[I];
  end;
end;

function FindRunningProcessesInDir(const TargetDir: String; var FoundList: String): Integer;
var
  Snapshot: THandle;
  Entry: TProcessEntry32;
  Pid: DWORD;
  ExePath: String;
  TargetPrefix: String;
  ExeName: String;
  Count: Integer;
begin
  Count := 0;
  FoundList := '';
  TargetPrefix := Uppercase(TargetDir);
  if (Length(TargetPrefix) > 0) and (TargetPrefix[Length(TargetPrefix)] <> '\') then
    TargetPrefix := TargetPrefix + '\';
  if Length(TargetPrefix) < 5 then
    Exit;

  Snapshot := CreateToolhelp32Snapshot(2, 0); // TH32CS_SNAPPROCESS = 2
  if Snapshot <> THandle(-1) then
  begin
    Entry.dwSize := SizeOf(Entry);
    if Process32First(Snapshot, Entry) then
    begin
      repeat
        Pid := Entry.th32ProcessID;
        if Pid > 4 then
        begin
          ExePath := GetProcessPath(Pid);
          if ExePath <> '' then
          begin
            if Pos(TargetPrefix, Uppercase(ExePath)) = 1 then
            begin
              Count := Count + 1;
              ExeName := WideCharArrayToString(Entry.szExeFile);
              if ExeName = '' then
                ExeName := ExtractFileName(ExePath);
              if FoundList <> '' then
                FoundList := FoundList + #13#10;
              FoundList := FoundList + '  - ' + ExeName + ' (PID ' + IntToStr(Pid) + ')';
            end;
          end;
        end;
      until not Process32Next(Snapshot, Entry);
    end;
    CloseHandle(Snapshot);
  end;
  Result := Count;
end;

procedure RequestGracefulShutdown(const TargetDir: String);
var
  PandeshExe: String;
  ResultCode: Integer;
  DataDir, CoreJson, CoreToken: String;
  JsonContent, TokenContent: AnsiString;
  PortStr, TokenStr, CurlArgs: String;
  P, PEnd: Integer;
begin
  PandeshExe := TargetDir + '\electron\Pandesh.exe';
  if FileExists(PandeshExe) then
  begin
    Log('Requesting graceful Electron shutdown via ' + PandeshExe + ' "' + TargetDir + '\app" --shutdown-for-upgrade');
    Exec(PandeshExe, '"' + TargetDir + '\app" --shutdown-for-upgrade', TargetDir, SW_HIDE, ewNoWait, ResultCode);
  end;

#ifdef SmokeBuild
  // Smoke build: never fall back to the owner's real profile. Only the
  // isolated data directory handed in by the smoke harness is ever read.
  DataDir := GetEnv('KARKEDIKHA_DESKTOP_DATA_DIR');
  if DataDir = '' then
  begin
    Log('Smoke build without KARKEDIKHA_DESKTOP_DATA_DIR: skipping Core shutdown request');
    Exit;
  end;
#else
  DataDir := ExpandConstant('{localappdata}\KarkeDikha\desktop');
#endif
  CoreJson := DataDir + '\core.json';
  CoreToken := DataDir + '\core.token';
  if FileExists(CoreJson) and FileExists(CoreToken) then
  begin
    if LoadStringFromFile(CoreJson, JsonContent) and LoadStringFromFile(CoreToken, TokenContent) then
    begin
      TokenStr := Trim(String(TokenContent));
      P := Pos('"port":', String(JsonContent));
      if P > 0 then
      begin
        P := P + 7;
        while (P <= Length(JsonContent)) and ((JsonContent[P] = ' ') or (JsonContent[P] = #9)) do
          P := P + 1;
        PEnd := P;
        while (PEnd <= Length(JsonContent)) and (JsonContent[PEnd] >= '0') and (JsonContent[PEnd] <= '9') do
          PEnd := PEnd + 1;
        PortStr := Copy(String(JsonContent), P, PEnd - P);
        if (PortStr <> '') and (TokenStr <> '') then
        begin
          Log('Requesting authenticated Core shutdown at port ' + PortStr);
          CurlArgs := '--connect-timeout 2 -m 3 -s -X POST http://127.0.0.1:' + PortStr + '/v1/core/shutdown -H "Authorization: Bearer ' + TokenStr + '" -H "Idempotency-Key: upgrade-shutdown" -H "Content-Type: application/json" -d "{}"';
          if FileExists(ExpandConstant('{sys}\curl.exe')) then
            Exec(ExpandConstant('{sys}\curl.exe'), CurlArgs, '', SW_HIDE, ewWaitUntilTerminated, ResultCode)
          else
            Exec('curl.exe', CurlArgs, '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
        end;
      end;
    end;
  end;
end;

// Build 237: the one idle signal (GET /v1/core/update-readiness), the same answer the deploy guard and the in-app
// updater read. Returns the reasons Core is busy, one per line, or '' ONLY when Core is not running (no core.json) or
// answers that it is idle. Fails closed (review D): a missing token, no answer, an error status or an answer without
// "idle" is "busy or unknown", never idle.
function CoreBusyDetail(): String;
var
  DataDir, CoreJson, CoreToken, OutFile, CurlArgs, PortStr, TokenStr, Body, Unknown: String;
  JsonContent, TokenContent, ReadinessContent: AnsiString;
  P, PEnd, ResultCode: Integer;
begin
  Result := '';
  Unknown := 'Pandesh did not say whether it is busy (it may be starting, busy, or an older version that cannot tell).';
#ifdef SmokeBuild
  DataDir := GetEnv('KARKEDIKHA_DESKTOP_DATA_DIR');
  if DataDir = '' then
    Exit;
#else
  DataDir := ExpandConstant('{localappdata}\KarkeDikha\desktop');
#endif
  CoreJson := DataDir + '\core.json';
  CoreToken := DataDir + '\core.token';
  // No discovery record: Core is not running, so nothing can be cut off.
  if not FileExists(CoreJson) then
    Exit;
  Result := Unknown;
  if not FileExists(CoreToken) then
    Exit;
  if not (LoadStringFromFile(CoreJson, JsonContent) and LoadStringFromFile(CoreToken, TokenContent)) then
    Exit;
  TokenStr := Trim(String(TokenContent));
  P := Pos('"port":', String(JsonContent));
  if P = 0 then
    Exit;
  P := P + 7;
  while (P <= Length(JsonContent)) and ((JsonContent[P] = ' ') or (JsonContent[P] = #9)) do
    P := P + 1;
  PEnd := P;
  while (PEnd <= Length(JsonContent)) and (JsonContent[PEnd] >= '0') and (JsonContent[PEnd] <= '9') do
    PEnd := PEnd + 1;
  PortStr := Copy(String(JsonContent), P, PEnd - P);
  if (PortStr = '') or (TokenStr = '') then
    Exit;
  OutFile := ExpandConstant('{tmp}\core-readiness.json');
  DeleteFile(OutFile);
  CurlArgs := '--connect-timeout 2 -m 5 -s -f -o "' + OutFile + '" http://127.0.0.1:' + PortStr + '/v1/core/update-readiness -H "Authorization: Bearer ' + TokenStr + '"';
  if FileExists(ExpandConstant('{sys}\curl.exe')) then
    Exec(ExpandConstant('{sys}\curl.exe'), CurlArgs, '', SW_HIDE, ewWaitUntilTerminated, ResultCode)
  else
    Exec('curl.exe', CurlArgs, '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  if not LoadStringFromFile(OutFile, ReadinessContent) then
    Exit;
  Body := String(ReadinessContent);
  if Pos('"idle":true', Body) > 0 then
  begin
    Result := '';
    Exit;
  end;
  if Pos('"idle":false', Body) = 0 then
    Exit;
  Result := 'Pandesh reports work in progress.';
  P := Pos('"reasons":[', Body);
  if P > 0 then
  begin
    Body := Copy(Body, P + 11, Length(Body));
    PEnd := Pos(']', Body);
    if PEnd > 1 then
    begin
      Result := Copy(Body, 1, PEnd - 1);
      StringChangeEx(Result, '","', #13#10, True);
      StringChangeEx(Result, '"', '', True);
      if Length(Result) > 600 then
        Result := Copy(Result, 1, 600) + '...';
    end;
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  InstallDir: String;
  FoundList: String;
  Count, Attempt: Integer;
  UserChoice: Integer;
  PromptMsg: String;
  BusyAsked: Boolean;
  BusyDetail: String;
begin
  Result := '';
  NeedsRestart := False;
  BusyAsked := False;
  InstallDir := ExpandConstant('{app}');

  if not DirExists(InstallDir) then
    Exit;

  while True do
  begin
    Count := FindRunningProcessesInDir(InstallDir, FoundList);
    if Count = 0 then
    begin
      Log('No running processes found in ' + InstallDir);
      Exit;
    end;

    Log('Found ' + IntToStr(Count) + ' running process(es) in ' + InstallDir + ': ' + FoundList);
    // Build 237: ask before stopping a Pandesh that is still working (a silent install was already cleared by its caller).
    if (not BusyAsked) and (not WizardSilent) then
    begin
      BusyAsked := True;
      BusyDetail := CoreBusyDetail();
      if BusyDetail <> '' then
      begin
        Log('Core reports it is busy: ' + BusyDetail);
        if MsgBox('Pandesh is still working:' + #13#10#13#10 + BusyDetail + #13#10#13#10 +
                  'Install the update now? Running tasks are stopped at a safe point and shown as interrupted; you can resume them after the update.' + #13#10#13#10 +
                  'Click No to cancel Setup and try again later.', mbConfirmation, MB_YESNO) <> IDYES then
        begin
          Result := 'Setup was cancelled because Pandesh is still working. Nothing was changed.';
          Exit;
        end;
      end;
    end;
    RequestGracefulShutdown(InstallDir);

    // Bounded timeout: wait up to 50 seconds (250 x 200ms) for verified process termination. Build 236: Core's shutdown
    // gives work in flight up to 30 s and settles the rest as interrupted before it exits; the host waits 45 s for it.
    for Attempt := 1 to 250 do
    begin
      Sleep(200);
      Count := FindRunningProcessesInDir(InstallDir, FoundList);
      if Count = 0 then
      begin
        Log('All processes in ' + InstallDir + ' have terminated successfully');
        Exit;
      end;
    end;

    Log('Processes remained locked after shutdown timeout: ' + FoundList);
    if WizardSilent then
    begin
      Result := 'Setup was unable to automatically close all Pandesh applications in ' + InstallDir + ':' + #13#10 + FoundList;
      Exit;
    end;

    PromptMsg := 'Setup detected that the following Pandesh applications are currently running and could not be automatically closed:' + #13#10#13#10 +
                 FoundList + #13#10#13#10 +
                 'Please close these applications to continue with the upgrade.' + #13#10#13#10 +
                 'Click Retry to try again, or Cancel to exit Setup.';

    UserChoice := MsgBox(PromptMsg, mbError, MB_RETRYCANCEL);
    if UserChoice <> IDRETRY then
    begin
      Result := 'Setup was cancelled because applications in the installation directory are still running.';
      Exit;
    end;
  end;
end;
