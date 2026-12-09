!define KTIBA_PROGID "app.ktiba.editor.Document"
!define KTIBA_CAPABILITIES "Software\Ktiba\Capabilities"

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr SHCTX "Software\Classes\${KTIBA_PROGID}" "" "Ktiba document"
  WriteRegStr SHCTX "Software\Classes\${KTIBA_PROGID}\DefaultIcon" "" '$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0'
  WriteRegStr SHCTX "Software\Classes\${KTIBA_PROGID}\shell\open\command" "" '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\"'
  WriteRegStr SHCTX "Software\Classes\.md\OpenWithProgids" "${KTIBA_PROGID}" ""
  WriteRegStr SHCTX "Software\Classes\.txt\OpenWithProgids" "${KTIBA_PROGID}" ""
  WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe" "FriendlyAppName" "Ktiba"
  WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe\SupportedTypes" ".md" ""
  WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe\SupportedTypes" ".txt" ""
  WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe\shell\open\command" "" '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\"'
  WriteRegStr SHCTX "${KTIBA_CAPABILITIES}" "ApplicationName" "Ktiba"
  WriteRegStr SHCTX "${KTIBA_CAPABILITIES}" "ApplicationDescription" "Offline Markdown and text editor"
  WriteRegStr SHCTX "${KTIBA_CAPABILITIES}\FileAssociations" ".md" "${KTIBA_PROGID}"
  WriteRegStr SHCTX "${KTIBA_CAPABILITIES}\FileAssociations" ".txt" "${KTIBA_PROGID}"
  WriteRegStr SHCTX "Software\RegisteredApplications" "Ktiba" "${KTIBA_CAPABILITIES}"
  !insertmacro UPDATEFILEASSOC
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    ReadRegStr $R0 SHCTX "Software\Classes\${KTIBA_PROGID}\shell\open\command" ""
    ${If} $R0 == '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\"'
      DeleteRegValue SHCTX "Software\Classes\.md\OpenWithProgids" "${KTIBA_PROGID}"
      DeleteRegValue SHCTX "Software\Classes\.txt\OpenWithProgids" "${KTIBA_PROGID}"
      DeleteRegKey /ifempty SHCTX "Software\Classes\.md\OpenWithProgids"
      DeleteRegKey /ifempty SHCTX "Software\Classes\.txt\OpenWithProgids"
      DeleteRegKey SHCTX "Software\Classes\${KTIBA_PROGID}"
      DeleteRegKey SHCTX "${KTIBA_CAPABILITIES}"
      DeleteRegKey /ifempty SHCTX "Software\Ktiba"
      DeleteRegValue SHCTX "Software\RegisteredApplications" "Ktiba"
      ReadRegStr $R0 SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe\shell\open\command" ""
      ${If} $R0 == '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\"'
        DeleteRegKey SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe"
      ${EndIf}
      !insertmacro UPDATEFILEASSOC
    ${EndIf}
  ${EndIf}
!macroend
