; Installing over a running Klorn. The installer's own check asks Windows to
; close it, and Windows can refuse that on the first update after an install:
; the installer then stops and the old version stays. So Klorn is closed here,
; before that check, and before the old version's uninstaller, which has the
; same check.
;
; What is being written in Klorn is kept in its window only, so it is never
; closed without a question. A silent install (/S) can ask nobody: over a running
; Klorn it installs nothing and ends with 3. If Klorn cannot be closed, the
; installer says so and offers the download page.

!macro KLORN_SAY result english korean chinese
  ; The installer itself speaks English only: these follow Windows' language.
  System::Call 'kernel32::GetUserDefaultUILanguage() i .r0'
  IntOp $0 $0 & 0x3FF
  StrCpy ${result} "${english}"
  ${If} $0 = 0x12
    StrCpy ${result} "${korean}"
  ${ElseIf} $0 = 0x04
    StrCpy ${result} "${chinese}"
  ${EndIf}
!macroend

; The first place in the installer where everything the function needs is defined.
!macro NSIS_HOOK_PREFINISHPAGE
  !define MUI_CUSTOMFUNCTION_GUIINIT KlornCloseFirst

  Function KlornCloseFirst
    Push $0
    Push $R7
    Push $R8
    Push $R9
    ${If} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
      nsis_tauri_utils::FindProcessCurrentUser "${MAINBINARYNAME}.exe"
      Pop $R9
      ${If} $R9 = 0
        ${If} ${Silent}
          !insertmacro WriteErrorToConsole "Klorn is running: close it first, or install without /S.$\n"
          SetErrorLevel 3
          Quit
        ${EndIf}
        !insertmacro KLORN_SAY $R7 \
          "Klorn is open. Close it and install ${VERSION}?$\r$\n$\r$\nAnything you are still writing in it would be lost. To finish that first, choose Cancel." \
          "Klorn이 켜져 있어요. 닫고 ${VERSION}을 설치할까요?$\r$\n$\r$\n쓰던 글이 있다면 사라져요. 먼저 마무리하려면 취소를 눌러 주세요." \
          "Klorn 正在运行。要关闭它并安装 ${VERSION} 吗?$\r$\n$\r$\n如果有尚未写完的内容,将会丢失。如需先完成,请选择“取消”。"
        ${If} ${Cmd} `MessageBox MB_OKCANCEL|MB_ICONQUESTION|MB_SETFOREGROUND "$R7" IDCANCEL`
          SetErrorLevel 1
          Quit
        ${EndIf}
      ${EndIf}
      nsis_tauri_utils::KillProcessCurrentUser "${MAINBINARYNAME}.exe"
      Pop $R9
      ; Until Windows lets go of the file, for at most 15 seconds.
      StrCpy $R8 0
      ${Do}
        ClearErrors
        FileOpen $R9 "$INSTDIR\${MAINBINARYNAME}.exe" a
        ${IfNot} ${Errors}
          FileClose $R9
          ${ExitDo}
        ${EndIf}
        Sleep 250
        IntOp $R8 $R8 + 1
      ${LoopUntil} $R8 >= 60
      ClearErrors
      ${If} $R8 >= 60
        ${IfNot} ${Silent}
          !insertmacro KLORN_SAY $R7 \
            "Klorn ${VERSION} was not installed: the open Klorn could not be closed. The version you have stays.$\r$\n$\r$\nRestart the PC and run the installer again. Open the download page now?" \
            "Klorn ${VERSION}을 설치하지 못했어요. 켜져 있는 Klorn을 닫을 수 없었어요. 지금 버전은 그대로 있어요.$\r$\n$\r$\nPC를 다시 시작한 뒤 설치 파일을 다시 실행해 주세요. 다운로드 페이지를 열까요?" \
            "未能安装 Klorn ${VERSION}:无法关闭正在运行的 Klorn。现有版本保持不变。$\r$\n$\r$\n请重启电脑后再次运行安装程序。现在打开下载页面吗?"
          ${If} ${Cmd} `MessageBox MB_YESNO|MB_ICONSTOP|MB_SETFOREGROUND "$R7" IDYES`
            ExecShell "open" "https://github.com/k08200/klorn/releases/tag/desktop-win-v${VERSION}"
          ${EndIf}
        ${EndIf}
        SetErrorLevel 2
        Quit
      ${EndIf}
    ${EndIf}
    Pop $R9
    Pop $R8
    Pop $R7
    Pop $0
  FunctionEnd
!macroend

; Again right before the copy: a silent install has no window to begin with, and
; Klorn may have been opened again meanwhile.
!macro NSIS_HOOK_PREINSTALL
  Call KlornCloseFirst
!macroend
