MIDI DIRECTOR — NATIVE WINDOWS VIRTUAL MIDI DRIVER FOLDER (teVirtualMIDI)
==========================================================================

To enable built-in system-wide Windows WinMM virtual MIDI ports ("Midi Director Out"
and "Midi Director In") with ZERO third-party loopMIDI setup for end users, obtain
the official Tobias Erichsen teVirtualMIDI SDK redistributables and place both files
into this folder BEFORE running BUILD-WINDOWS-APP.bat:

  1. teVirtualMIDI64.dll
     - 64-bit WinMM user-mode bridge library loaded dynamically by Midi Director
       via koffi FFI in the following priority order:
         (1) <InstallDir>\resources\drivers\teVirtualMIDI64.dll  (Packaged app)
         (2) <ProjectRoot>\resources\drivers\teVirtualMIDI64.dll (Dev mode)
         (3) C:\Windows\System32\teVirtualMIDI64.dll             (System-installed)

  2. teVirtualMIDISetup.exe
     - Official Tobias Erichsen kernel driver installer.
     - Automatically bundled into <InstallDir>\resources\drivers\ by electron-builder.
     - During installation of Midi Director Setup.exe, build\installer.nsh checks if
       C:\Windows\System32\teVirtualMIDI64.dll already exists. If missing, NSIS runs:
         teVirtualMIDISetup.exe /VERYSILENT /NORESTART
       completely hidden via nsExec::ExecToLog with zero visible terminal or popup windows.

What End Users See Inside Windows Booth Apps (QLC+, Presenter, FL Studio, Ableton):
  * "Midi Director Out" — Appears as a standard MIDI Input inside QLC+, Presenter, and DAWs
                          so Midi Director can merge iPad Wi-Fi rtpMIDI, USB, and PC apps
                          straight into lighting and presentation software.
  * "Midi Director In"  — Appears as a standard MIDI Output in Windows MIDI software so
                          local apps can send notes/cues into Midi Director's merge engine.

Safe Fallback Behavior:
  - If teVirtualMIDI64.dll is not present (e.g., local dev checkout) or the kernel driver
    is not yet installed, Midi Director NEVER crashes. It gracefully falls back to scanning
    existing loopMIDI and hardware MIDI ports via jzz and reports the exact status
    ('active' | 'missing_dll' | 'driver_not_installed') in the Windows & Booth tab.
