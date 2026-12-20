' Nobitex Panel - hidden launcher used by the desktop shortcut.
'   panel already running -> just open it in the default browser
'   panel not running     -> start the hidden watchdog (scheduled task, else run-panel.ps1),
'                            wait for the port, then open the browser
' No console window is shown at any point. ASCII only on purpose (VBScript encoding).
Option Explicit

Dim sh, fso, svcDir, rootDir, port, baseUrl, i

Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
svcDir = fso.GetParentFolderName(WScript.ScriptFullName)
rootDir = fso.GetParentFolderName(svcDir)
port = ReadPort(fso.BuildPath(rootDir, ".env"))
baseUrl = "http://localhost:" & port & "/"

' /status is only for checking from a terminal: cscript //nologo service\panel.vbs /status
If WScript.Arguments.Named.Exists("status") Then
  If PanelUp(baseUrl) Then
    WScript.Echo "panel is UP on port " & port
    WScript.Quit 0
  End If
  WScript.Echo "panel is DOWN on port " & port
  WScript.Quit 1
End If

If PanelUp(baseUrl) Then
  sh.Run baseUrl, 1, False
  WScript.Quit 0
End If

' Normal way: the "TradeMan Panel" scheduled task runs the watchdog hidden and also
' restarts the panel if it crashes later.
If sh.Run("schtasks.exe /query /tn ""TradeMan Panel""", 0, True) = 0 Then
  sh.Run "schtasks.exe /run /tn ""TradeMan Panel""", 0, False
  For i = 1 To 30
    WScript.Sleep 1000
    If PanelUp(baseUrl) Then
      sh.Run baseUrl, 1, False
      WScript.Quit 0
    End If
  Next
End If

' Fallback: run the watchdog script directly (same thing, without the task).
If fso.FileExists(fso.BuildPath(svcDir, "run-panel.ps1")) Then
  sh.CurrentDirectory = rootDir
  sh.Run "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File """ & fso.BuildPath(svcDir, "run-panel.ps1") & """", 0, False
  For i = 1 To 20
    WScript.Sleep 1000
    If PanelUp(baseUrl) Then
      sh.Run baseUrl, 1, False
      WScript.Quit 0
    End If
  Next
End If

MsgBox "Nobitex Panel did not answer on port " & port & " after 45 seconds." & vbCrLf & vbCrLf & _
       "Look at the end of logs\panel.log in the Nobitex2 folder to see why.", _
       vbExclamation, "Nobitex Panel"
WScript.Quit 1

Function ReadPort(envPath)
  Dim ts, line, v
  ReadPort = 3000
  If Not fso.FileExists(envPath) Then Exit Function
  Set ts = fso.OpenTextFile(envPath, 1)
  Do Until ts.AtEndOfStream
    line = Trim(ts.ReadLine)
    If UCase(Left(line, 5)) = "PORT=" Then
      v = Trim(Mid(line, 6))
      If IsNumeric(v) Then ReadPort = CLng(v)
    End If
  Loop
  ts.Close
End Function

Function PanelUp(u)
  Dim http
  PanelUp = False
  On Error Resume Next
  Set http = CreateObject("MSXML2.XMLHTTP.6.0")
  If Err.Number <> 0 Then
    Err.Clear
    Set http = CreateObject("MSXML2.XMLHTTP")
  End If
  If Err.Number <> 0 Then
    Err.Clear
    On Error GoTo 0
    Exit Function
  End If
  http.Open "GET", u & "api/version", False
  http.Send
  If Err.Number = 0 Then
    If http.Status = 200 Then PanelUp = True
  End If
  Err.Clear
  On Error GoTo 0
End Function
