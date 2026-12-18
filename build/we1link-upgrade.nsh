; In-place upgrades. Only used in the installer, never in the uninstaller.
!include "FileFunc.nsh"
!include "WordFunc.nsh"
!include "LogicLib.nsh"
!define /ifndef WL_RUN_KEY "Software\Microsoft\Windows\CurrentVersion\Run"
Var WLScope
Var WLRecorded
Var WLUninstall
Var WLIcon
Var WLRun
Var WLConflict
Var WLFile
Var WLVersion
Var WLTarget
Var WLStageDir
Var WLBackup
Var WLError
Var WLVerified

!macro customInit
  Call WLDetect
!macroend

!macro customInstallMode
  ${If} $WLScope == "CurrentUser"
    StrCpy $isForceCurrentInstall "1"
  ${ElseIf} $WLScope == "all"
    StrCpy $isForceMachineInstall "1"
  ${EndIf}
!macroend

!macro WLStop code zh en
  !insertmacro WLText $WLError "${zh}" "${en}"
  DetailPrint "$WLError"
  MessageBox MB_ICONSTOP|MB_OK "$WLError" /SD IDOK
  SetErrorLevel ${code}
  Quit
!macroend

; Gather evidence in both scopes. Never interpret a command as executable code.
!macro WLRead root scope
  ReadRegStr $0 ${root} "${INSTALL_REGISTRY_KEY}" InstallLocation
  ReadRegStr $1 ${root} "${UNINSTALL_REGISTRY_KEY}" UninstallString
  ReadRegStr $2 ${root} "${UNINSTALL_REGISTRY_KEY}" DisplayVersion
  ReadRegStr $3 ${root} "${UNINSTALL_REGISTRY_KEY}" DisplayIcon
  ReadRegStr $4 ${root} "${UNINSTALL_REGISTRY_KEY}" DisplayName
  ReadRegStr $5 ${root} "${UNINSTALL_REGISTRY_KEY}" InstallLocation
  ReadRegStr $6 ${root} "${INSTALL_REGISTRY_KEY}" ShortcutName
  ${If} "$0$1$2$3$4$5$6" != ""
    ${If} $WLScope != ""
      !insertmacro WLStop 41 "检测到两个安装范围。请先修复冲突记录。" "Both installation scopes exist. Resolve the conflict first."
    ${EndIf}
    StrCpy $WLScope "${scope}"
    StrCpy $WLDir "$0"
    StrCpy $WLUninstall "$1"
    StrCpy $WLRecorded "$2"
    StrCpy $WLIcon "$3"
    ${If} $5 != ""
      ${If} $0 != ""
      ${AndIf} $0 != $5
        StrCpy $WLConflict 1
      ${EndIf}
      StrCpy $WLDir "$5"
    ${EndIf}
  ${EndIf}
!macroend

!macro customHeader
  !ifndef WL_STAGED_SETUP
    !error "Use scripts/release/build.cjs for the staged Windows installer"
  !endif
  !insertmacro WLDetection
  !insertmacro WLDeployment
!macroend

!macro WLDetection
; Read the first version translation and the product name of each PE.
; Do not execute the old program or rely on the directory name alone.
Function WLReadIdentity
  StrCpy $WLVersion ""
  System::Call 'kernel32::GetFileAttributesW(w "$WLFile") i.r0'
  IntOp $0 $0 & 0x410
  StrCmp $0 0 0 done
  System::Call 'version::GetFileVersionInfoSizeW(w "$WLFile", p 0) i.r0'
  IntCmp $0 0 done done
  System::Alloc $0
  Pop $1
  StrCmp $1 0 done
  System::Call 'version::GetFileVersionInfoW(w "$WLFile", i 0, i r0, p r1) i.r2'
  StrCmp $2 0 release
  System::Call 'version::VerQueryValueW(p r1, w "\VarFileInfo\Translation", *p .r3, *i .r4) i.r2'
  StrCmp $2 0 release
  System::Call '*$3(&i2 .r4, &i2 .r5)'
  IntFmt $4 "%04X" $4
  IntFmt $5 "%04X" $5
  System::Call 'version::VerQueryValueW(p r1, w "\StringFileInfo\$4$5\ProductName", *p .r3, *i .r4) i.r2'
  StrCmp $2 0 release
  System::Call 'kernel32::lstrcpynW(w .r6, p r3, i ${NSIS_MAX_STRLEN})'
  StrCmp $6 "${PRODUCT_NAME}" 0 release
  ClearErrors
  GetDLLVersion "$WLFile" $2 $3
  IfErrors release
  IntOp $4 $2 >> 16
  IntOp $5 $2 & 0xffff
  IntOp $6 $3 >> 16
  StrCpy $WLVersion "$4.$5.$6"
  release:
    System::Free $1
  done:
FunctionEnd

Function WLVerifyDirectory
  StrCpy $WLVerified ""
  StrCmp $WLTarget "" done
  GetFullPathName $0 "$WLTarget"
  StrCmp $0 $WLTarget 0 done
  ${GetParent} "$WLTarget" $0
  StrCmp $0 "" done
  System::Call 'kernel32::GetFileAttributesW(w "$WLTarget") i.r0'
  IntOp $0 $0 & 0x410
  IntCmp $0 16 0 done done
  System::Call 'kernel32::GetFileAttributesW(w "$WLTarget\resources") i.r0'
  IntOp $0 $0 & 0x410
  IntCmp $0 16 0 done done
  IfFileExists "$WLTarget\resources\app.asar" 0 done
  IfFileExists "$WLTarget\CampusLink.exe" done
  StrCpy $WLFile "$WLTarget\${APP_EXECUTABLE_FILENAME}"
  Call WLReadIdentity
  StrCmp $WLVersion "" done
  StrCpy $R9 $WLVersion
  StrCpy $WLFile "$WLTarget\${UNINSTALL_FILENAME}"
  Call WLReadIdentity
  StrCmp $WLVersion $R9 0 done
  StrCpy $WLVerified $WLVersion
  done:
FunctionEnd

Function WLDetect
  StrCpy $WLMode fresh
  StrCpy $WLConflict 0
  !insertmacro WLRead HKCU CurrentUser
  !insertmacro WLRead HKLM all
  ReadRegStr $WLRun HKCU "${WL_RUN_KEY}" "${APP_ID}"
  ${If} $WLScope == ""
    ${If} $WLRun == ""
      ${If} ${isUpdated}
        !insertmacro WLStop 43 "未检测到可更新的安装记录。请核实旧版位置。" "No installation found for this update."
      ${EndIf}
      Return
    ${EndIf}
    StrCpy $WLScope CurrentUser
    StrCpy $WLConflict 1
  ${EndIf}
  ${If} $WLScope == "all"
  ${AndIf} ${isForCurrentUser}
    Goto blocked
  ${EndIf}
  ${If} $WLScope == "CurrentUser"
  ${AndIf} ${isForAllUsers}
    Goto blocked
  ${EndIf}
  ${If} $WLScope == "all"
    StrCpy $hasPerMachineInstallation "1"
    StrCpy $hasPerUserInstallation "0"
    !insertmacro setInstallModePerAllUsers
  ${Else}
    StrCpy $hasPerMachineInstallation "0"
    StrCpy $hasPerUserInstallation "1"
    !insertmacro setInstallModePerUser
  ${EndIf}
  ; Recover the path from a quoted uninstall record if InstallLocation is absent.
  ${If} $WLUninstall != ""
    ${WordFind} "$WLUninstall" '"' "+1" $0
    ${GetParent} "$0" $1
    ${If} $WLDir == ""
      StrCpy $WLDir "$1"
    ${EndIf}
    ${If} $0 != "$WLDir\${UNINSTALL_FILENAME}"
      StrCpy $WLConflict 1
    ${EndIf}
  ${EndIf}
  ${If} $WLIcon != ""
  ${AndIf} $WLIcon != "$WLDir\${APP_EXECUTABLE_FILENAME},0"
  ${AndIf} $WLIcon != "$WLDir\uninstallerIcon.ico"
    StrCpy $WLConflict 1
  ${EndIf}
  ${If} $WLRun != ""
    ${WordFind} "$WLRun" '"' "+1" $0
    ${If} $0 != "$WLDir\${APP_EXECUTABLE_FILENAME}"
      StrCpy $WLConflict 1
    ${EndIf}
  ${EndIf}
  StrCpy $WLTarget "$WLDir"
  Call WLVerifyDirectory
  ${If} $WLRecorded != ""
  ${AndIf} $WLRecorded != $WLVerified
    StrCpy $WLConflict 1
  ${EndIf}
  ${If} $WLVerified == ""
  ${OrIf} $WLConflict == 1
    IfSilent blocked
    !insertmacro WLText $0 "安装记录不完整或有冲突。请选择原来的微连程序文件夹，或取消并恢复原磁盘。" "Select the original We1Link folder or cancel and reconnect the original drive."
    nsDialogs::SelectFolderDialog "$0" "$WLDir"
    Pop $WLTarget
    StrCmp $WLTarget "error" blocked
    Call WLVerifyDirectory
    StrCmp $WLVerified "" blocked
    StrCpy $WLDir "$WLTarget"
  ${EndIf}
  StrCpy $WLFrom $WLVerified
  ${VersionCompare} "$WLFrom" "${VERSION}" $0
  ${If} $0 == 1
    !insertmacro WLStop 42 "已安装的微连版本较新，无法覆盖为旧版。" "A newer version of We1Link is installed. Downgrade blocked."
  ${ElseIf} $0 == 0
    StrCpy $WLMode repair
  ${Else}
    StrCpy $WLMode upgrade
  ${EndIf}
  StrCpy $INSTDIR "$WLDir"
  Return
  blocked:
    !insertmacro WLStop 43 "未核实原微连目录。未更改任何安装文件。" "The previous installation could not be verified. No changes made."
FunctionEnd

!macroend

!macro WLDeployment
; Final check in the installation section also covers silent installs and UAC.
Function WLPreflight
  ${If} $WLMode != fresh
    StrCmp $WLScope $installMode 0 unsafe
    ${If} $WLUninstall != ""
      ReadRegStr $0 SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" UninstallString
      StrCmp $0 $WLUninstall 0 unsafe
    ${EndIf}
    StrCpy $INSTDIR "$WLDir"
    StrCpy $WLTarget "$WLDir"
    Call WLVerifyDirectory
    StrCmp $WLVerified $WLFrom 0 unsafe
  ${Else}
    ; Never accept a stale /D override on top of an existing directory.
    ReadRegStr $0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
    ReadRegStr $1 SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" UninstallString
    StrCmp "$0$1" "" 0 unsafe
    Push "$INSTDIR"
    Call CampusLinkNormalizeInstallPath
    Pop $0
    StrCmp $0 "" unsafe
    StrCpy $INSTDIR "$0"
    ; Fresh installs require an absent or empty dedicated directory.
    IfFileExists "$INSTDIR" 0 space
    System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR") i.r1'
    IntOp $1 $1 & 0x410
    IntCmp $1 16 0 unsafe unsafe
    System::Call 'shlwapi::PathIsDirectoryEmptyW(w "$INSTDIR") i.r1'
    StrCmp $1 1 0 unsafe
  ${EndIf}
  space:
    ${GetParent} "$INSTDIR" $0
    StrCmp $0 "" unsafe
    StrCpy $1 $0 1 -1
    StrCmp $1 ":" 0 +2
      StrCpy $0 "$0\"
    ClearErrors
    CreateDirectory "$0"
    IfErrors denied
    ${DriveSpace} "$0" "/D=F /S=K" $1
    SectionGetSize 0 $2
    IntOp $2 $2 + 4096
    IntCmpU $1 $2 scratch denied scratch
  scratch:
    ${DriveSpace} "$TEMP" "/D=F /S=K" $1
    IntOp $2 $2 * 2
    IntCmpU $1 $2 writable denied writable
  writable:
    ClearErrors
    GetTempFileName $1 "$0"
    IfErrors denied
    Delete "$1"
    IfErrors denied
    Return
  unsafe:
    !insertmacro WLStop 44 "目标目录不为空或安装记录已变化。请核实原目录后重试。" "The folder is occupied or has changed. Check the installation path and retry."
  denied:
    !insertmacro WLStop 45 "目标磁盘空间或写入权限不足。" "Not enough disk space or write permission on the destination drive."
FunctionEnd

Function WLStage
  StrCpy $WLDir "$INSTDIR"
  System::Call 'kernel32::GetTickCount() i.r0'
  StrCpy $WLStageDir "$WLDir.staging-$0"
  StrCpy $WLBackup "$WLDir.previous-$WLFrom-$0"
  System::Call 'kernel32::CreateDirectoryW(w "$WLStageDir", p 0) i.r0 ?e'
  Pop $1
  StrCmp $0 1 0 failed
  StrCpy $INSTDIR "$WLStageDir\${APP_FILENAME}"
  ClearErrors
  SetOutPath "$INSTDIR"
  IfErrors failed
  Return
  failed:
    !insertmacro WLStop 46 "无法创建临时安装目录。原文件未更改。$\r$\n$WLStageDir ($0 / $1)" "Could not create staging folder. Existing files are unchanged.$\r$\n$WLStageDir ($0 / $1)"
FunctionEnd

Function WLCommit
  SetOutPath "$TEMP"
  StrCpy $WLTarget "$INSTDIR"
  Call WLVerifyDirectory
  StrCmp $WLVerified "${VERSION}" 0 invalid
  IfFileExists "$INSTDIR\resources\app.asar.unpacked\dist\We1Link.NetworkObserver.exe" 0 invalid
  IfFileExists "$INSTDIR\icudtl.dat" 0 invalid
  IfFileExists "$INSTDIR\resources.pak" 0 invalid
  ${If} $WLMode == repair
    ReadINIStr $0 "$WLDir\resources\we1link-upgrade.ini" Upgrade From
    ReadINIStr $1 "$WLDir\resources\we1link-upgrade.ini" Upgrade To
    ${If} $1 == "${VERSION}"
      ${VersionCompare} "$0" "$1" $2
      ${If} $2 == 2
      ${AndIf} $0 != ""
        StrCpy $WLFrom $0
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ${If} $WLFrom != ""
  ${AndIf} $WLFrom != "${VERSION}"
    ClearErrors
    WriteINIStr "$INSTDIR\resources\we1link-upgrade.ini" Upgrade From "$WLFrom"
    WriteINIStr "$INSTDIR\resources\we1link-upgrade.ini" Upgrade To "${VERSION}"
    IfErrors invalid
  ${EndIf}
  ${If} $WLMode != fresh
    StrCpy $WLTarget "$WLDir"
    Call WLVerifyDirectory
    ${If} $WLMode == upgrade
      StrCmp $WLVerified $WLFrom 0 invalid
    ${Else}
      StrCmp $WLVerified "${VERSION}" 0 invalid
    ${EndIf}
    ClearErrors
    Rename "$WLDir" "$WLBackup"
    IfErrors locked
  ${Else}
    ; Remove only an empty directory created by the directory chooser.
    RMDir "$WLDir"
  ${EndIf}
  ClearErrors
  Rename "$INSTDIR" "$WLDir"
  IfErrors rollback
  RMDir "$WLStageDir"
  StrCpy $INSTDIR "$WLDir"
  SetOutPath "$INSTDIR"
  Return
  rollback:
    ${If} $WLMode != fresh
      ClearErrors
      Rename "$WLBackup" "$WLDir"
      IfErrors recovery
    ${EndIf}
  locked:
    !insertmacro WLStop 47 "目录被占用或没有权限。请关闭微连后重试。原程序已保留。" "Folder locked. Close We1Link and retry. Original program retained."
  recovery:
    !insertmacro WLStop 48 "请将备份目录恢复到原位置。备份在 $WLBackup" "Restore the original folder from $WLBackup"
  invalid:
    !insertmacro WLStop 49 "安装文件校验失败。原目录保持不变。" "The staged installation could not be verified. Original folder kept."
FunctionEnd

!macroend

!macro customInstall
  ReadRegStr $0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
  ReadRegStr $1 SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" DisplayVersion
  ReadRegStr $2 SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" DisplayIcon
  ${If} $0 != "$INSTDIR"
  ${OrIf} $1 != "${VERSION}"
  ${OrIf} $2 != "$appExe,0"
  ${OrIfNot} ${FileExists} "$appExe"
    !insertmacro WLStop 50 "安装信息写入失败。请保留备份并检查权限。" "Registration failed. Keep the backup and check permissions."
  ${EndIf}
  ${If} $WLRun != ""
    ; Only repair an existing enabled We1Link entry. Never enable autostart.
    ReadRegStr $0 HKCU "${WL_RUN_KEY}" "${APP_ID}"
    ${If} $0 == $WLRun
      ${WordFind} "$0" '"' "+1" $1
      ${GetFileName} "$1" $2
      ${If} $2 == "${APP_EXECUTABLE_FILENAME}"
      ${AndIf} $1 != "$appExe"
        WriteRegStr HKCU "${WL_RUN_KEY}" "${APP_ID}" '"$appExe" --autostart'
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ${If} $WLMode != fresh
    WriteRegStr SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" PreviousDirectory "$WLBackup"
  ${EndIf}
!macroend
