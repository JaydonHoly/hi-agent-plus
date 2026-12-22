import { execFile } from "node:child_process";
import path from "node:path";

export interface SystemFileIcon {
  icon: string;
  extension: string;
}

const ICON_CACHE = new Map<string, Promise<string | null>>();

const SHELL_ICON_SCRIPT = `
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class HipsShellIcon {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct SHFILEINFO {
    public IntPtr hIcon;
    public int iIcon;
    public uint dwAttributes;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)]
    public string szDisplayName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=80)]
    public string szTypeName;
  }
  [DllImport("shell32.dll", CharSet=CharSet.Unicode)]
  public static extern IntPtr SHGetFileInfo(string pszPath, uint dwFileAttributes, ref SHFILEINFO psfi, uint cbFileInfo, uint uFlags);
  [DllImport("user32.dll")]
  public static extern bool DestroyIcon(IntPtr hIcon);
}
"@
$target = $env:HIPS_ICON_PATH
if ([string]::IsNullOrWhiteSpace($target)) { exit 2 }
if ([string]::IsNullOrWhiteSpace([System.IO.Path]::GetExtension($target))) { exit 3 }
$info = New-Object HipsShellIcon+SHFILEINFO
$flags = 0x000000100 -bor 0x000000010 -bor 0x000000400
$result = [HipsShellIcon]::SHGetFileInfo($target, 0x80, [ref]$info, [System.Runtime.InteropServices.Marshal]::SizeOf($info), $flags)
if ($result -eq [IntPtr]::Zero -or $info.hIcon -eq [IntPtr]::Zero) { exit 4 }
try {
  $icon = [System.Drawing.Icon]::FromHandle($info.hIcon)
  $bmp = New-Object System.Drawing.Bitmap 32, 32
  $graphics = [System.Drawing.Graphics]::FromImage($bmp)
  $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $graphics.Clear([System.Drawing.Color]::Transparent)
  $graphics.DrawIcon($icon, (New-Object System.Drawing.Rectangle 0, 0, 32, 32))
  $graphics.Dispose()
  $stream = New-Object System.IO.MemoryStream
  $bmp.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
  $bytes = $stream.ToArray()
  $stream.Dispose()
  $bmp.Dispose()
  [Console]::Out.Write([Convert]::ToBase64String($bytes))
} finally {
  [HipsShellIcon]::DestroyIcon($info.hIcon) | Out-Null
}
`;

function readSystemIcon(filePath: string): Promise<string | null> {
  if (process.platform !== "win32") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const child = execFile(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", SHELL_ICON_SCRIPT],
        {
          env: { ...process.env, HIPS_ICON_PATH: filePath },
          windowsHide: true,
          timeout: 8000,
          maxBuffer: 2 * 1024 * 1024,
        },
        (error, stdout) => {
          if (error) {
            resolve(null);
            return;
          }
          const base64 = stdout.trim();
          if (!base64 || !/^[A-Za-z0-9+/=]+$/.test(base64)) {
            resolve(null);
            return;
          }
          resolve(`data:image/png;base64,${base64}`);
        },
      );
      child.stdin?.end();
    } catch {
      resolve(null);
    }
  });
}

export function resolveSystemFileIcon(filePath: string): Promise<SystemFileIcon | null> {
  const extension = path.extname(filePath).toLowerCase();
  if (!extension) return Promise.resolve(null);
  let cached = ICON_CACHE.get(extension);
  if (!cached) {
    cached = readSystemIcon(filePath);
    ICON_CACHE.set(extension, cached);
  }
  return cached.then((icon) => (icon ? { icon, extension } : null));
}
