; A PDF Asztal megjelenik a Windowsban a PDF-ek „Társítás” (Megnyitás ezzel) listáján és az alapértelmezett alkalmazások között.
; Az alapértelmezett PDF-olvasót szándékosan nem állítja át: azt a felhasználó választja ki.
; Az electron-builder saját fileAssociations beállítása ezt felülírná (Software\Classes\.pdf), ezért nem azt használjuk.
!macro customInstall
  WriteRegStr SHCTX "Software\Classes\PDFAsztal.pdf" "" "PDF-dokumentum"
  WriteRegStr SHCTX "Software\Classes\PDFAsztal.pdf\DefaultIcon" "" "$appExe,0"
  WriteRegStr SHCTX "Software\Classes\PDFAsztal.pdf\shell\open\command" "" '"$appExe" "%1"'
  WriteRegStr SHCTX "Software\Classes\.pdf\OpenWithProgids" "PDFAsztal.pdf" ""
  WriteRegStr SHCTX "Software\PDF Asztal\Capabilities" "ApplicationName" "PDF Asztal"
  WriteRegStr SHCTX "Software\PDF Asztal\Capabilities" "ApplicationDescription" "PDF-olvasó és -szerkesztő"
  WriteRegStr SHCTX "Software\PDF Asztal\Capabilities\FileAssociations" ".pdf" "PDFAsztal.pdf"
  WriteRegStr SHCTX "Software\RegisteredApplications" "PDF Asztal" "Software\PDF Asztal\Capabilities"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegKey SHCTX "Software\Classes\PDFAsztal.pdf"
    DeleteRegValue SHCTX "Software\Classes\.pdf\OpenWithProgids" "PDFAsztal.pdf"
    DeleteRegKey SHCTX "Software\PDF Asztal"
    DeleteRegValue SHCTX "Software\RegisteredApplications" "PDF Asztal"
    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
  ${endIf}
!macroend
