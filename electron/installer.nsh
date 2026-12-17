; ObsiForge v2.0.0b Custom NSIS Installer Script
!macro customHeader
  BrandingText "ObsiForge v2.0.0b — Multi-Cloud Minecraft Control Plane"
!macroend

!macro preInit
  SetRegView 64
!macroend

Function .onVerifyInstDir
  # Prevent installing directly to a root drive (e.g. "C:\", "D:\")
  Push $0
  Push $1

  StrLen $0 "$INSTDIR"
  IntCmp $0 3 is_root is_root not_root

is_root:
  StrCpy $1 "$INSTDIR" 1 -1
  StrCmp $1 "\" has_slash no_slash

has_slash:
  StrCpy $INSTDIR "$INSTDIR" -1
  StrCpy $INSTDIR "$INSTDIR\ObsiForge"
  Goto not_root

no_slash:
  StrCpy $INSTDIR "$INSTDIR\ObsiForge"
  Goto not_root

not_root:
  Pop $1
  Pop $0
FunctionEnd

!macro customInstall
  CreateDirectory "$INSTDIR"
  CreateDirectory "$INSTDIR\runtimes"
  WriteRegStr HKCU "Software\ObsiForge" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\ObsiForge" "Version" "2.0.0b"
  # If running silent in-place update (/S), relaunch ObsiForge automatically
  IfSilent 0 +2
    Exec '"$INSTDIR\ObsiForge.exe"'
!macroend

!macro customUnInstall
  DeleteRegKey HKCU "Software\ObsiForge"
!macroend
