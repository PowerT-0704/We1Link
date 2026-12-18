!ifndef WE1LINK_UI_INCLUDED
!define WE1LINK_UI_INCLUDED

!include "MUI2.nsh"
!include "nsDialogs.nsh"

; Keep the standard keyboard, screen reader and system DPI behavior. Artwork
; is rendered at twice the base dialog resolution and contains no instructions.
ManifestDPIAware true
SetFont "Microsoft YaHei UI" 9
!define MUI_BGCOLOR "F8FCFF"
!define MUI_TEXTCOLOR "183958"
!define MUI_HEADERIMAGE_BITMAP_STRETCH FitControl
!define MUI_WELCOMEFINISHPAGE_BITMAP_STRETCH FitControl
!define MUI_UNWELCOMEFINISHPAGE_BITMAP_STRETCH FitControl

Var WLTitle
Var WLBody

; Use NSIS's selected language. PRIMARYLANGID is 4 for Chinese locales.
!macro WLText out zh en
  Push $R9
  IntOp $R9 $LANGUAGE & 1023
  ${If} $R9 == 4
    StrCpy ${out} "${zh}"
  ${Else}
    StrCpy ${out} "${en}"
  ${EndIf}
  Pop $R9
!macroend

!macro WLHeader zh en zhSub enSub
  !insertmacro WLText $WLTitle "${zh}" "${en}"
  !insertmacro WLText $WLBody "${zhSub}" "${enSub}"
  !insertmacro MUI_HEADER_TEXT "$WLTitle" "$WLBody"
  SetCtlColors $mui.Header.Text "14558C" "F8FCFF"
!macroend

!macro WLProgressColors
  System::Call 'uxtheme::SetWindowTheme(p $mui.InstFilesPage.ProgressBar, w " ", w " ")'
  SendMessage $mui.InstFilesPage.ProgressBar ${PBM_SETBARCOLOR} 0 0xD09937
  SendMessage $mui.InstFilesPage.ProgressBar ${PBM_SETBKCOLOR} 0 0xFFF6EB
  SetCtlColors $mui.InstFilesPage "183958" "F8FCFF"
  SetCtlColors $mui.InstFilesPage.Text "285675" "F8FCFF"
  SetCtlColors $mui.InstFilesPage.Log "285675" "FFFFFF"
!macroend

!ifndef BUILD_UNINSTALLER
  Var WLAction
  Var WLDirectoryTitle
  Var WLDirectoryHint
  Var WLDirectoryText
  Var WLReviewWindow
  Var WLReviewField
  Var WLVersionFont

  !macro customWelcomePage
    Function WLWelcome
      ${If} $WLMode != "fresh"
        Abort
      ${EndIf}
      !insertmacro WLText $WLTitle "欢迎使用微连 We1Link" "Welcome to We1Link"
      !insertmacro WLText $WLBody "轻松连接宜宾校区校园网。$\r$\n$\r$\n安装后，你可以在微连中设置有线和 Wi-Fi 偏好，随时查看认证状态。$\r$\n$\r$\n选择「下一步」开始安装。" "Connect to the Yibin campus network.$\r$\n$\r$\nAfter setup, choose your Ethernet and Wi-Fi preferences and check your connection in We1Link.$\r$\n$\r$\nSelect Next to get started."
      !insertmacro WLText $WLDirectoryTitle "安装位置" "Installation folder"
      !insertmacro WLText $WLDirectoryHint "选择存放微连程序文件的文件夹。" "Choose where to install We1Link."
      !insertmacro WLText $WLDirectoryText "微连会使用独立的程序文件夹。选择「浏览」可更改位置，确认后选择「安装」。" "We1Link uses its own folder. Select Browse to change the location, then Install to continue."
    FunctionEnd
    !define MUI_PAGE_CUSTOMFUNCTION_PRE WLWelcome
    !define MUI_WELCOMEPAGE_TITLE "$WLTitle"
    !define MUI_WELCOMEPAGE_TEXT "$WLBody"
    !insertmacro MUI_PAGE_WELCOME
    !ifndef INSTALL_MODE_PER_ALL_USERS
      !define MUI_PAGE_CUSTOMFUNCTION_SHOW WLScopeShow
    !endif
  !macroend

  !macro WLDirectoryPageUI
    !define MUI_PAGE_HEADER_TEXT "$WLDirectoryTitle"
    !define MUI_PAGE_HEADER_SUBTEXT "$WLDirectoryHint"
    !define MUI_DIRECTORYPAGE_TEXT_TOP "$WLDirectoryText"
    !define MUI_DIRECTORYPAGE_BGCOLOR "FFFFFF"
    !define MUI_DIRECTORYPAGE_TEXTCOLOR "143D63"
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW WLDirectoryShow
  !macroend

  !macro customPageAfterChangeDir
    !ifndef INSTALL_MODE_PER_ALL_USERS
      Function WLScopeShow
        !insertmacro WLText $WLBody "仅为当前 Windows 用户安装" "Install just for me"
        SendMessage $MultiUser.InstallModePage.CurrentUser ${WM_SETTEXT} 0 "STR:$WLBody"
        !insertmacro WLHeader "选择安装范围" "Who can use We1Link?" "为当前用户或这台电脑上的所有用户安装。" "Choose your account or everyone on this PC."
        SetCtlColors $MultiUser.InstallModePage "183958" "F8FCFF"
        SetCtlColors $MultiUser.InstallModePage.Text "285675" "F8FCFF"
        SetCtlColors $RadioButtonLabel1 "385975" "F8FCFF"
        SetCtlColors $MultiUser.InstallModePage.AllUsers "183958" "F8FCFF"
        SetCtlColors $MultiUser.InstallModePage.CurrentUser "183958" "F8FCFF"
      FunctionEnd
    !endif

    !ifdef allowToChangeInstallationDirectory
      Function WLDirectoryShow
        SetCtlColors $mui.DirectoryPage "183958" "F8FCFF"
        SetCtlColors $mui.DirectoryPage.Text "285675" "F8FCFF"
        SetCtlColors $mui.DirectoryPage.DirectoryBox "285675" "F8FCFF"
        SetCtlColors $mui.DirectoryPage.SpaceAvailable "385975" "F8FCFF"
        SetCtlColors $mui.DirectoryPage.SpaceRequired "385975" "F8FCFF"
        SetCtlColors $mui.Header.Text "14558C" "F8FCFF"
        SendMessage $mui.Button.Next ${WM_SETTEXT} 0 "STR:$(^InstallBtn)"
      FunctionEnd
    !endif

    ; Page custom deliberately does not consume MUI_PAGE_CUSTOMFUNCTION_PRE.
    ; The template must still run instFilesPre on the actual files page.
    Page custom WLReview
    Function WLReview
      ${If} $WLMode == "fresh"
        Abort
      ${EndIf}
      ${If} $WLMode == "repair"
        !insertmacro WLHeader "修复微连 We1Link" "Repair We1Link" "重新安装当前版本的程序文件。" "Reinstall the current version in place."
        !insertmacro WLText $WLAction "立即修复" "Repair now"
      ${Else}
        !insertmacro WLHeader "更新微连 We1Link" "Update We1Link" "在原安装位置升级到新版本。" "Install the new version in the same folder."
        !insertmacro WLText $WLAction "立即更新" "Update now"
      ${EndIf}
      nsDialogs::Create 1018
      Pop $WLReviewWindow
      ${If} $WLReviewWindow == error
        Quit
      ${EndIf}
      SetCtlColors $WLReviewWindow "183958" "F8FCFF"
      !insertmacro WLText $WLBody "版本" "Version"
      ${NSD_CreateLabel} 9u 9u 280u 11u "$WLBody"
      Pop $WLReviewField
      SetCtlColors $WLReviewField "3F6384" "F8FCFF"
      ${If} $WLMode == "repair"
        StrCpy $WLBody "We1Link   ${VERSION}"
      ${Else}
        StrCpy $WLBody "$WLFrom    →    ${VERSION}"
      ${EndIf}
      ${NSD_CreateLabel} 9u 23u 280u 15u "$WLBody"
      Pop $WLReviewField
      ${If} $WLVersionFont == ""
        CreateFont $WLVersionFont "Microsoft YaHei UI" 12 600
      ${EndIf}
      SendMessage $WLReviewField ${WM_SETFONT} $WLVersionFont 1
      SetCtlColors $WLReviewField "155C9A" "F8FCFF"
      ${If} $installMode == "all"
        !insertmacro WLText $WLBody "安装位置   ·   所有用户" "Installation folder   ·   All users"
      ${Else}
        !insertmacro WLText $WLBody "安装位置   ·   当前用户" "Installation folder   ·   Current user"
      ${EndIf}
      ${NSD_CreateLabel} 9u 45u 280u 12u "$WLBody"
      Pop $WLReviewField
      SetCtlColors $WLReviewField "3F6384" "F8FCFF"
      ${NSD_CreateText} 9u 59u 280u 15u "$WLDir"
      Pop $WLReviewField
      SendMessage $WLReviewField ${EM_SETREADONLY} 1 0
      SetCtlColors $WLReviewField "143D63" "FFFFFF"
      !insertmacro WLText $WLBody "智能切网接续默认开启，切换时可能短暂断网。$\r$\n$\r$\n继续会关闭微连，保留账号、偏好与开机启动设置。" "Smart handoff is on by default. You may go offline briefly.$\r$\n$\r$\nSetup will close We1Link and keep your accounts, preferences and startup settings."
      ${NSD_CreateLabel} 9u 87u 280u 45u "$WLBody"
      Pop $WLReviewField
      SetCtlColors $WLReviewField "285675" "F8FCFF"
      EnableWindow $mui.Button.Back 0
      SendMessage $mui.Button.Next ${WM_SETTEXT} 0 "STR:$WLAction"
      ${NSD_SetFocus} $mui.Button.Next
      nsDialogs::Show
    FunctionEnd
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW WLProgress
  !macroend

  !macro customFinishPage
    LangString WLReady 2052 "微连 We1Link ${VERSION} 已就绪。$\r$\n选择「完成」关闭向导。"
    LangString WLReady 1033 "We1Link ${VERSION} is ready.$\r$\nSelect Finish to close setup."
    Function WLProgress
      ${If} $WLMode == "repair"
        !insertmacro WLHeader "正在修复微连" "Repairing We1Link" "正在重新安装程序文件，请稍候。" "Please wait while setup replaces the application files."
      ${ElseIf} $WLMode == "upgrade"
        !insertmacro WLHeader "正在更新微连" "Updating We1Link" "正在升级至 ${VERSION}，请稍候。" "Please wait while setup installs version ${VERSION}."
      ${Else}
        !insertmacro WLHeader "正在安装微连" "Installing We1Link" "正在安装 ${VERSION}，请稍候。" "Please wait while setup installs version ${VERSION}."
      ${EndIf}
      !insertmacro WLProgressColors
    FunctionEnd

    Function WLFinished
      ${If} $WLMode == "repair"
        !insertmacro WLText $WLTitle "修复完成" "Repair complete"
      ${ElseIf} $WLMode == "upgrade"
        !insertmacro WLText $WLTitle "更新完成" "Update complete"
      ${Else}
        !insertmacro WLText $WLTitle "安装完成" "Installation complete"
      ${EndIf}
      !insertmacro WLText $WLAction "启动微连 We1Link" "Launch We1Link"
    FunctionEnd
    !ifndef HIDE_RUN_AFTER_FINISH
      Function WLLaunch
        ${If} ${isUpdated}
          StrCpy $1 "--updated"
        ${Else}
          StrCpy $1 ""
        ${EndIf}
        ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
      FunctionEnd
      !define MUI_FINISHPAGE_RUN
      !define MUI_FINISHPAGE_RUN_FUNCTION WLLaunch
      !define MUI_FINISHPAGE_RUN_TEXT "$WLAction"
    !endif
    !define MUI_PAGE_CUSTOMFUNCTION_PRE WLFinished
    !define MUI_FINISHPAGE_TITLE "$WLTitle"
    !define MUI_FINISHPAGE_TEXT "$(WLReady)"
    !insertmacro MUI_PAGE_FINISH
  !macroend

!else
  Var WLRemovingTitle
  Var WLRemovingText
  !macro customUnWelcomePage
    Function un.WLWelcome
      !insertmacro WLText $WLRemovingTitle "正在卸载微连" "Removing We1Link"
      !insertmacro WLText $WLRemovingText "正在移除程序文件，请稍候。" "Please wait while We1Link is removed."
      !insertmacro WLText $WLTitle "卸载微连 We1Link" "Uninstall We1Link"
      !insertmacro WLText $WLBody "向导将从这台电脑移除微连的程序文件和快捷方式。$\r$\n$\r$\n请先从系统托盘退出微连，再继续卸载。" "Setup will remove We1Link and its shortcuts from this computer.$\r$\n$\r$\nBefore continuing, exit We1Link from the system tray."
    FunctionEnd
    !define MUI_PAGE_CUSTOMFUNCTION_PRE un.WLWelcome
    !define MUI_WELCOMEPAGE_TITLE "$WLTitle"
    !define MUI_WELCOMEPAGE_TEXT "$WLBody"
    !insertmacro MUI_UNPAGE_WELCOME
    !define MUI_PAGE_HEADER_TEXT "$WLRemovingTitle"
    !define MUI_PAGE_HEADER_SUBTEXT "$WLRemovingText"
    !ifndef INSTALL_MODE_PER_ALL_USERS
      !define MUI_PAGE_CUSTOMFUNCTION_SHOW un.WLScope
    !else
      !define MUI_PAGE_CUSTOMFUNCTION_SHOW un.WLProgress
    !endif
  !macroend

  !macro customUninstallPage
    !ifndef INSTALL_MODE_PER_ALL_USERS
      Function un.WLScope
        !insertmacro WLHeader "选择卸载范围" "Choose an installation" "请选择需要移除的微连安装。" "Choose the copy of We1Link to remove."
        SetCtlColors $MultiUser.InstallModePage "183958" "F8FCFF"
      FunctionEnd
    !else
      Function un.WLProgress
        !insertmacro WLHeader "正在卸载微连" "Removing We1Link" "正在移除程序文件，请稍候。" "Please wait while We1Link is removed."
        !insertmacro WLProgressColors
      FunctionEnd
    !endif
    Function un.WLFinished
      !insertmacro WLText $WLTitle "卸载完成" "Uninstall complete"
      !insertmacro WLText $WLBody "微连已从这台电脑移除。$\r$\n$\r$\n选择「完成」关闭向导。" "We1Link has been removed from this computer.$\r$\n$\r$\nSelect Finish to close setup."
    FunctionEnd
    !define MUI_PAGE_CUSTOMFUNCTION_PRE un.WLFinished
    !define MUI_FINISHPAGE_TITLE "$WLTitle"
    !define MUI_FINISHPAGE_TEXT "$WLBody"
  !macroend
!endif
!endif
