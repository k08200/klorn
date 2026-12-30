; An unattended install (silent, or the updater's passive mode) over a running
; Klorn: close it here and wait until Windows has let go of its file. Otherwise the
; installer asks Windows to close it, and Windows can refuse that on the first
; update after an install: the installer then stops and the old version stays.
; Somebody installing by hand is asked by that check first, so nothing here.
!macro NSIS_HOOK_PREINSTALL
  ${If} ${Silent}
  ${OrIf} $PassiveMode = 1
    ${If} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
      Push $R8
      Push $R9
      nsis_tauri_utils::KillProcessCurrentUser "${MAINBINARYNAME}.exe"
      Pop $R9
      StrCpy $R8 0
      ; At most 15 seconds; after that the installer says what is wrong itself.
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
      Pop $R9
      Pop $R8
    ${EndIf}
  ${EndIf}
!macroend
