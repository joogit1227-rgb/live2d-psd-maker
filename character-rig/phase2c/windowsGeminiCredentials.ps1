param(
    [ValidateSet('read', 'register', 'register-console', 'remove', 'test')][string]$Action,
    [string]$Caption = 'Live2D4PSD - Gemini API key',
    [string]$Message = 'Paste your Gemini API key in the password field.'
)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;

public static class LocalGeminiCredential {
    private const string Target = "Live2D4PSD/Gemini";
    private const int Generic = 1;
    private const int NotFound = 1168;
    private const int Cancelled = 1223;
    private const int PersistLocalMachine = 2;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct Credential {
        public uint Flags;
        public uint Type;
        public string TargetName;
        public string Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public uint BlobSize;
        public IntPtr Blob;
        public uint Persist;
        public uint AttributeCount;
        public IntPtr Attributes;
        public string TargetAlias;
        public string UserName;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct PromptInfo {
        public int Size;
        public IntPtr Parent;
        public string Message;
        public string Caption;
        public IntPtr Banner;
    }

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredReadW(string target, int type, int flags, out IntPtr credential);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredWriteW(ref Credential credential, int flags);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredDeleteW(string target, int type, int flags);
    [DllImport("advapi32.dll")]
    private static extern void CredFree(IntPtr credential);
    [DllImport("credui.dll", CharSet = CharSet.Unicode)]
    private static extern int CredUIPromptForCredentialsW(ref PromptInfo info, string target, IntPtr context,
        int authError, StringBuilder name, int nameSize, StringBuilder password, int passwordSize, ref bool save, int flags);

    private static string Read(string target) {
        IntPtr item;
        if (!CredReadW(target, Generic, 0, out item)) {
            int error = Marshal.GetLastWin32Error();
            if (error == NotFound) return "";
            throw new Win32Exception(error);
        }
        try {
            var credential = (Credential)Marshal.PtrToStructure(item, typeof(Credential));
            if (credential.BlobSize < 40 || credential.BlobSize > 512 || credential.BlobSize % 2 != 0)
                throw new InvalidOperationException("Invalid credential size.");
            return Marshal.PtrToStringUni(credential.Blob, (int)credential.BlobSize / 2);
        } finally { CredFree(item); }
    }

    private static bool IsValidKey(string key) {
        return key.Length >= 20 && key.Length <= 256
            && Regex.IsMatch(key, @"\A(?:AQ\.)?[A-Za-z0-9_-]+\z");
    }

    public static string Read() {
        string key = Read(Target);
        if (key.Length != 0 && !IsValidKey(key))
            throw new InvalidOperationException("Invalid credential format.");
        return key;
    }

    private static void Write(string target, string key) {
        IntPtr blob = Marshal.StringToCoTaskMemUni(key);
        try {
            var credential = new Credential {
                Type = Generic, TargetName = target, Blob = blob, BlobSize = (uint)key.Length * 2,
                Persist = PersistLocalMachine, UserName = "Gemini"
            };
            if (!CredWriteW(ref credential, 0)) throw new Win32Exception(Marshal.GetLastWin32Error());
        } finally {
            for (int i = 0; i < key.Length; i++) Marshal.WriteInt16(blob, i * 2, 0);
            Marshal.FreeCoTaskMem(blob);
        }
    }

    public static string Register(string caption, string message) {
        const int GenericCredentials = 0x40000;
        const int AlwaysShowUi = 0x80;
        const int DoNotPersist = 0x2;
        const int KeepUserName = 0x100000;
        var info = new PromptInfo { Size = Marshal.SizeOf(typeof(PromptInfo)), Caption = caption, Message = message };
        var name = new StringBuilder("Gemini", 514);
        var password = new StringBuilder(257);
        bool save = false;
        int result = CredUIPromptForCredentialsW(ref info, Target, IntPtr.Zero, 0,
            name, name.Capacity, password, password.Capacity, ref save,
            GenericCredentials | AlwaysShowUi | DoNotPersist | KeepUserName);
        try {
            if (result == Cancelled) return "cancelled";
            if (result != 0) throw new Win32Exception(result);
            return Save(password.ToString());
        } finally {
            for (int i = 0; i < password.Length; i++) password[i] = '\0';
        }
    }

    public static string Save(string input) {
        string key = input.Trim();
        if (!IsValidKey(key)) return "invalid";
        Write(Target, key);
        return "saved";
    }

    private static void Remove(string target) {
        if (CredDeleteW(target, Generic, 0)) return;
        int error = Marshal.GetLastWin32Error();
        if (error != NotFound) throw new Win32Exception(error);
    }

    public static void Remove() { Remove(Target); }

    public static bool TestRoundTrip() {
        string testTarget = Target + "/Test/" + Guid.NewGuid().ToString("N");
        string first = Guid.NewGuid().ToString("N"), second = "AQ." + Guid.NewGuid().ToString("N");
        if (!IsValidKey(first) || !IsValidKey(second) || IsValidKey("x." + first)) return false;
        try {
            if (Read(testTarget) != "") return false;
            Write(testTarget, first);
            if (Read(testTarget) != first) return false;
            Write(testTarget, second);
            if (Read(testTarget) != second) return false;
        } finally { Remove(testTarget); }
        return Read(testTarget) == "";
    }
}
'@

switch ($Action) {
    'read' { [Console]::Write([LocalGeminiCredential]::Read()) }
    'register' {
        [Console]::Write([LocalGeminiCredential]::Register($Caption, $Message))
    }
    'register-console' {
        $secret = Read-Host 'Paste the Gemini API key here, then press Enter (input hidden)' -AsSecureString
        $buffer = [IntPtr]::Zero
        try {
            $buffer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
            $result = [LocalGeminiCredential]::Save([Runtime.InteropServices.Marshal]::PtrToStringBSTR($buffer))
            if ($result -eq 'saved') {
                Write-Host 'Gemini API key saved. Reload the AI editor in your browser.'
            } else {
                Write-Host 'Invalid Gemini API key format. Nothing was saved.'
            }
        } finally {
            if ($buffer -ne [IntPtr]::Zero) {
                [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($buffer)
            }
            $secret.Dispose()
        }
    }
    'remove' { [LocalGeminiCredential]::Remove() }
    'test' {
        if (-not [LocalGeminiCredential]::TestRoundTrip()) { exit 1 }
        [Console]::Write('passed')
    }
}
