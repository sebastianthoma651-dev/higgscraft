param([Parameter(Position=0)][string]$cmd, [Parameter(Position=1)][string]$a1, [Parameter(Position=2)][string]$a2, [Parameter(Position=3)][string]$a3, [Parameter(Position=4)][string]$a4)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class U32 {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, int data, UIntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr e);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
}
"@
$SHOTS = "C:\Users\sebas\Projects\filmwerk\engine\shots"
function MoveTo($x, $y) { [U32]::SetCursorPos([int]$x, [int]$y) | Out-Null; Start-Sleep -Milliseconds 60 }
switch ($cmd) {
  "shot" {
    $name = if ($a1) { $a1 } else { "screen" }
    $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
    $bmp.Save("$SHOTS\$name.png")
    Write-Output "saved $name.png"
  }
  "focus" {
    $h = [U32]::FindWindow("Tauri Window", "Filmwerk")
    if ($h -ne [IntPtr]::Zero) { if ([U32]::IsIconic($h)) { [U32]::ShowWindow($h, 9) | Out-Null }; if (-not [U32]::IsZoomed($h)) { [U32]::ShowWindow($h, 3) | Out-Null }; [U32]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero); [U32]::SetForegroundWindow($h) | Out-Null; [U32]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero); Start-Sleep -Milliseconds 350; Write-Output "focused" } else { Write-Output "no window" }
  }
  "max" {
    $h = [U32]::FindWindow("Tauri Window", "Filmwerk")
    if ($h -ne [IntPtr]::Zero) { if (-not [U32]::IsZoomed($h)) { [U32]::ShowWindow($h, 3) | Out-Null }; Start-Sleep -Milliseconds 400; Write-Output "maximized" } else { Write-Output "no window" }
  }
  "click" {
    MoveTo $a1 $a2
    [U32]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 50; [U32]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
  }
  "rclick" {
    MoveTo $a1 $a2
    [U32]::mouse_event(8, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 50; [U32]::mouse_event(16, 0, 0, 0, [UIntPtr]::Zero)
  }
  "dclick" {
    MoveTo $a1 $a2
    1..2 | ForEach-Object { [U32]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 40; [U32]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 70 }
  }
  "move" { MoveTo $a1 $a2 }
  "scroll" {
    MoveTo $a1 $a2
    $d = if ($a3 -eq "down") { -600 } elseif ($a3 -eq "up") { 600 } else { [int]$a3 }
    [U32]::mouse_event(0x0800, 0, 0, $d, [UIntPtr]::Zero)
  }
  "drag" {
    MoveTo $a1 $a2
    [U32]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
    $x1 = [int]$a1; $y1 = [int]$a2; $x2 = [int]$a3; $y2 = [int]$a4
    for ($i = 1; $i -le 12; $i++) { MoveTo ($x1 + ($x2 - $x1) * $i / 12) ($y1 + ($y2 - $y1) * $i / 12) }
    Start-Sleep -Milliseconds 80
    [U32]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
  }
  "type" {
    [System.Windows.Forms.Clipboard]::SetText($a1)
    Start-Sleep -Milliseconds 120
    [System.Windows.Forms.SendKeys]::SendWait("^v")
    Start-Sleep -Milliseconds 120
  }
  "key" {
    # a1: sendkeys chord e.g. "{ENTER}", "^a", "{TAB}"
    [System.Windows.Forms.SendKeys]::SendWait($a1)
    Start-Sleep -Milliseconds 120
  }
  "selectall" { [System.Windows.Forms.SendKeys]::SendWait("^a"); Start-Sleep -Milliseconds 80 }
  "wait" { Start-Sleep -Milliseconds ([int]$a1) }
  "crop" {
    # crop name x y w h
    $name = $a1; $x = [int]$a2; $y = [int]$a3; $w = [int]$a4
    $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
    $r = New-Object System.Drawing.Rectangle $x, $y, $w, ([int]$w * 9 / 16)
    $c = $bmp.Clone($r, $bmp.PixelFormat)
    $c.Save("$SHOTS\$name.png")
    Write-Output "saved $name.png"
  }
}
