const { execFile } = require('child_process');

/**
 * Captures ONLY the currently active/foreground Windows window entirely in memory
 * and returns a PNG base64 string. Never writes any image file to disk.
 */
function captureForegroundWindowBase64() {
  return new Promise((resolve, reject) => {
    const psScript = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms

$code = @"
using System;
using System.Runtime.InteropServices;

public static class WinCapture {
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hWnd);

    [DllImport("dwmapi.dll")]
    public static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);

    [DllImport("user32.dll")]
    public static extern IntPtr SetProcessDpiAwarenessContext(IntPtr value);
}
"@

Add-Type -TypeDefinition $code -Language CSharp

# Per-Monitor DPI Aware v2 (-4) so coordinates match physical screen pixels
try { [void][WinCapture]::SetProcessDpiAwarenessContext([IntPtr](-4)) } catch {}

$hwnd = [WinCapture]::GetForegroundWindow()
if ($hwnd -eq [IntPtr]::Zero) {
    throw "Nessuna finestra attiva trovata."
}
if ([WinCapture]::IsIconic($hwnd)) {
    throw "La finestra attiva è ridotta a icona."
}

$rect = New-Object WinCapture+RECT
$DWMWA_EXTENDED_FRAME_BOUNDS = 9
$hr = [WinCapture]::DwmGetWindowAttribute($hwnd, $DWMWA_EXTENDED_FRAME_BOUNDS, [ref]$rect, [System.Runtime.InteropServices.Marshal]::SizeOf($rect))
if ($hr -ne 0) {
    [void][WinCapture]::GetWindowRect($hwnd, [ref]$rect)
}

$width = $rect.Right - $rect.Left
$height = $rect.Bottom - $rect.Top

if ($width -le 10 -or $height -le 10) {
    throw "La finestra attiva è troppo piccola per essere catturata."
}

$bmp = New-Object System.Drawing.Bitmap($width, $height, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
$graphics = [System.Drawing.Graphics]::FromImage($bmp)
try {
    $graphics.CopyFromScreen($rect.Left, $rect.Top, 0, 0, (New-Object System.Drawing.Size($width, $height)), [System.Drawing.CopyPixelOperation]::SourceCopy)

    # Downscale very large 4K windows slightly to keep API payload fast while preserving crisp text
    $maxWidth = 1920
    $finalBmp = $bmp
    if ($width -gt $maxWidth) {
        $newHeight = [int]([double]$height * ($maxWidth / [double]$width))
        $resized = New-Object System.Drawing.Bitmap($maxWidth, $newHeight)
        $g2 = [System.Drawing.Graphics]::FromImage($resized)
        $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $g2.DrawImage($bmp, 0, 0, $maxWidth, $newHeight)
        $g2.Dispose()
        $finalBmp = $resized
    }

    $ms = New-Object System.IO.MemoryStream
    $finalBmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    if ($finalBmp -ne $bmp) { $finalBmp.Dispose() }
    [Convert]::ToBase64String($ms.ToArray())
    $ms.Dispose()
} finally {
    $graphics.Dispose()
    $bmp.Dispose()
}
`;

    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
      { maxBuffer: 25 * 1024 * 1024, timeout: 10000 },
      (err, stdout, stderr) => {
        if (err) {
          const msg = (stderr || err.message || '').trim();
          return reject(new Error(msg || 'Impossibile catturare la finestra attiva.'));
        }
        const base64 = (stdout || '').trim();
        if (!base64) {
          return reject(new Error("L'immagine catturata è vuota."));
        }
        resolve(base64);
      }
    );
  });
}

module.exports = { captureForegroundWindowBase64 };
