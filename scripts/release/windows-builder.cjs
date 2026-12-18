'use strict';

// Prepare a private copy of the installed builder templates. Neither the npm
// cache nor node_modules is edited. Refuse a changed upstream control flow.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const nsis = require('app-builder-lib/out/targets/nsis/nsisUtil');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'we1link-nsis-'));
process.on('exit', () => {
  if (path.dirname(dir) === os.tmpdir() && /^we1link-nsis-\w+$/.test(path.basename(dir))) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
fs.cpSync(nsis.nsisTemplatesDir, dir, { recursive: true });

function replace(file, start, end, body) {
  const filename = path.join(dir, file);
  const source = fs.readFileSync(filename, 'utf8').replaceAll('\r\n', '\n');
  const i = source.indexOf(start);
  const j = source.indexOf(end, i + start.length);
  if (i < 0 || i !== source.lastIndexOf(start) || j < 0 || j !== source.lastIndexOf(end)) {
    throw new Error('Unexpected NSIS template in ' + file);
  }
  fs.writeFileSync(filename, source.slice(0, i) + body + '\n' + source.slice(j));
}

// Do not create a default directory while still deciding whether to upgrade.
replace('assistedInstaller.nsh', '    !insertmacro skipPageIfUpdated\n    !insertmacro MUI_PAGE_DIRECTORY', '    # pageDirectory leave', '    !insertmacro MUI_PAGE_DIRECTORY');
replace('installer.nsi', '  SetOutPath $INSTDIR', '  ${LogSet} on', '  SetOutPath $TEMP');
replace('installSection.nsh', 'StrCpy $appExe', '# must be called before', [
  'Call WLPreflight',
  'StrCpy $appExe "$INSTDIR\\${APP_EXECUTABLE_FILENAME}"',
].join('\n'));
// Scope the builder's close/retry logic to this exact executable path. Passing
// via a process-local variable also keeps apostrophes out of PowerShell code.
const processFile = path.join(dir, 'include/allowOnlyOneInstallerInstance.nsh');
const processSource = fs.readFileSync(processFile, 'utf8');
const prefixMatch = "$$_.Path.StartsWith('$INSTDIR', 'CurrentCultureIgnoreCase')";
if (processSource.split(prefixMatch).length !== 3) throw new Error('Unexpected process check in NSIS');
fs.writeFileSync(processFile, processSource
  .replace('!macro CHECK_APP_RUNNING', () => [
    '!macro CHECK_APP_RUNNING',
    '  System::Call \'kernel32::SetEnvironmentVariableW(w "WL_SETUP_PATH", w "$INSTDIR\\${APP_EXECUTABLE_FILENAME}")\'',
  ].join('\n'))
  .replaceAll(prefixMatch, () => '$$_.Path -eq $$env:WL_SETUP_PATH'));
// With PowerShell unavailable the upstream fallback can only match by image
// name. Ask the user to exit instead of terminating unrelated installations.
replace('include/allowOnlyOneInstallerInstance.nsh', '    !ifdef INSTALL_MODE_PER_ALL_USERS\n      nsExec::Exec `taskkill', '!macro _CHECK_APP_RUNNING', [
  '    MessageBox MB_OK|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDOK',
  '    SetErrorLevel 51',
  '    Quit',
  '  ${endIf}',
  '  Pop $0',
  '  Pop $0',
  '!macroend',
].join('\n'));
// The in-place review page already discloses the process close.
replace('include/allowOnlyOneInstallerInstance.nsh', '      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)"', '      doStopProcess:', [
  '      !ifdef BUILD_UNINSTALLER',
  '        MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDCANCEL IDOK doStopProcess',
  '        Quit',
  '      !endif',
].join('\n'));
// Never launch an old uninstaller from an arbitrary registry command. Extract
// to an empty sibling, verify the payload, then swap directories on one volume.
replace('include/installUtil.nsh', 'Function GetInQuotes', 'Var /GLOBAL isTryToKeepShortcuts', '');
replace('include/installUtil.nsh', '!macro readReg VAR ROOT_KEY', '!macro uninstallOldVersion ROOT_KEY', '');
replace('installSection.nsh', '!insertmacro uninstallOldVersion SHELL_CONTEXT', '!insertmacro registryAddInstallInfo', [
  'Call WLStage',
  '!insertmacro installApplicationFiles',
  'Call WLCommit',
  'ClearErrors',
].join('\n'));
// Code in the included .nsh is parsed before installer.nsi.
replace('installer.nsi', '!insertmacro customHeader', '!endif\n\nFunction .onInit', '  !define WL_STAGED_SETUP\n  !insertmacro customHeader');
nsis.nsisTemplatesDir = dir;
require('electron-builder/cli.js');
