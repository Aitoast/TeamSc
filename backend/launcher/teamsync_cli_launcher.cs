using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;

namespace TeamSync.CliLauncher
{
    internal static class NativeJob
    {
        private const int JobObjectExtendedLimitInformation = 9;
        private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;

        [StructLayout(LayoutKind.Sequential)]
        private struct IO_COUNTERS
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
            public IO_COUNTERS IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetInformationJobObject(
            IntPtr hJob,
            int infoType,
            ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION lpJobObjectInfo,
            uint cbJobObjectInfoLength);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr hObject);

        public sealed class KillOnCloseJob : IDisposable
        {
            private IntPtr _handle;

            public KillOnCloseJob()
            {
                _handle = CreateJobObject(IntPtr.Zero, null);
                if (_handle == IntPtr.Zero)
                {
                    return;
                }

                var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                uint length = (uint)Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
                if (!SetInformationJobObject(_handle, JobObjectExtendedLimitInformation, ref info, length))
                {
                    CloseHandle(_handle);
                    _handle = IntPtr.Zero;
                }
            }

            public void Assign(Process process)
            {
                if (_handle == IntPtr.Zero || process == null)
                {
                    return;
                }

                try
                {
                    AssignProcessToJobObject(_handle, process.Handle);
                }
                catch
                {
                    // Process may have exited already or outer job may restrict nesting on older Windows.
                }
            }

            public void Dispose()
            {
                if (_handle != IntPtr.Zero)
                {
                    CloseHandle(_handle);
                    _handle = IntPtr.Zero;
                }
            }
        }
    }

    internal static class Program
    {
        private static readonly Regex ScopePattern =
            new Regex(@"\A(?:team|team:[a-z0-9][a-z0-9_-]{0,31}|(?:user|publish):[a-z0-9_-]{1,32})\z",
                      RegexOptions.Compiled);

        private static readonly HashSet<string> AllowedBinaries =
            new HashSet<string>(StringComparer.OrdinalIgnoreCase)
            {
                "claude",
                "codex",
                "gemini",
                "agy",
            };

        private static readonly Regex NpmShimTargetPattern =
            new Regex(@"%dp0%\\(node_modules\\[^""'\r\n]+?\.c?m?js)\b", RegexOptions.IgnoreCase | RegexOptions.Compiled);

        private static readonly string[] PreservedEnvKeys =
        {
            "SYSTEMROOT",
            "WINDIR",
            "COMSPEC",
            "PATHEXT",
            "OS",
            "USERNAME",
            "USERDOMAIN",
            "COMPUTERNAME",
            "NUMBER_OF_PROCESSORS",
            "PROCESSOR_ARCHITECTURE",
            "PROCESSOR_IDENTIFIER",
            "USERPROFILE",
            "HOMEDRIVE",
            "HOMEPATH",
            "HOME",
            "APPDATA",
            "LOCALAPPDATA",
            "PROGRAMDATA",
            "PROGRAMFILES",
            "PROGRAMFILES(X86)",
            "COMMONPROGRAMFILES",
            "SSL_CERT_FILE",
            "SSL_CERT_DIR",
            "NODE_EXTRA_CA_CERTS",
            "HTTP_PROXY",
            "HTTPS_PROXY",
            "NO_PROXY",
            "ALL_PROXY",
            "LANG",
            "LC_ALL",
            "NO_COLOR",
            "FORCE_COLOR",
            "CLAUDE_CODE_GIT_BASH_PATH",
            "GOOGLE_CLOUD_PROJECT",
            "GOOGLE_CLOUD_LOCATION",
        };

        private static int Main(string[] args)
        {
            if (args.Length < 2)
            {
                Console.Error.WriteLine("Usage: teamsync_cli_launcher <scope> <cli-path> [cli-args...]");
                return 2;
            }

            string scope = args[0];
            string cliPathInput = args[1];

            if (!ScopePattern.IsMatch(scope))
            {
                Console.Error.WriteLine("Invalid scope.");
                return 2;
            }

            string cliPath;
            try
            {
                if (!Path.IsPathRooted(cliPathInput))
                {
                    Console.Error.WriteLine("CLI path must be absolute.");
                    return 2;
                }
                cliPath = Path.GetFullPath(cliPathInput);
            }
            catch
            {
                Console.Error.WriteLine("Invalid CLI path.");
                return 2;
            }

            if (!File.Exists(cliPath))
            {
                Console.Error.WriteLine("CLI executable not found.");
                return 2;
            }

            string binaryStem = Path.GetFileNameWithoutExtension(cliPath);
            if (!AllowedBinaries.Contains(binaryStem))
            {
                Console.Error.WriteLine("Unsupported CLI binary.");
                return 2;
            }

            var forwardedArgs = new List<string>(args.Length - 2);
            for (int i = 2; i < args.Length; i++)
            {
                forwardedArgs.Add(args[i]);
            }

            string targetExecutable;
            List<string> targetArgs;
            if (!ResolveInvocation(cliPath, forwardedArgs, out targetExecutable, out targetArgs))
            {
                Console.Error.WriteLine("Unable to resolve CLI target executable.");
                return 2;
            }

            string workingDir = Environment.CurrentDirectory;
            string isolatedTemp = Path.Combine(workingDir, ".teamsync-tmp");
            try
            {
                Directory.CreateDirectory(isolatedTemp);
            }
            catch
            {
                isolatedTemp = Path.GetTempPath();
            }

            var startInfo = new ProcessStartInfo
            {
                FileName = targetExecutable,
                Arguments = BuildWindowsCommandLine(targetArgs),
                WorkingDirectory = workingDir,
                UseShellExecute = false,
                RedirectStandardInput = false,
                RedirectStandardOutput = false,
                RedirectStandardError = false,
                CreateNoWindow = false,
            };

            ConfigureScopedEnvironment(startInfo, scope, binaryStem, targetExecutable, cliPath, isolatedTemp);

            using (var job = new NativeJob.KillOnCloseJob())
            using (var process = new Process { StartInfo = startInfo })
            {
                ConsoleCancelEventHandler cancelHandler = (sender, e) =>
                {
                    e.Cancel = true;
                    try
                    {
                        if (!process.HasExited)
                        {
                            process.Kill();
                        }
                    }
                    catch
                    {
                    }
                    job.Dispose();
                };

                Console.CancelKeyPress += cancelHandler;
                try
                {
                    if (!process.Start())
                    {
                        Console.Error.WriteLine("Failed to start CLI process.");
                        return 1;
                    }

                    job.Assign(process);
                    process.WaitForExit();
                    return process.ExitCode;
                }
                catch
                {
                    try
                    {
                        if (!process.HasExited)
                        {
                            process.Kill();
                        }
                    }
                    catch
                    {
                    }
                    Console.Error.WriteLine("CLI process execution failed.");
                    return 1;
                }
                finally
                {
                    Console.CancelKeyPress -= cancelHandler;
                }
            }
        }

        private static bool ResolveInvocation(
            string cliPath,
            List<string> cliArgs,
            out string executable,
            out List<string> args)
        {
            executable = null;
            args = null;

            string ext = Path.GetExtension(cliPath).ToLowerInvariant();
            if (ext == ".exe" || ext == ".com")
            {
                executable = cliPath;
                args = new List<string>(cliArgs);
                return true;
            }

            if (ext == ".cmd" || ext == ".bat")
            {
                string shimDir = Path.GetDirectoryName(cliPath);
                if (string.IsNullOrEmpty(shimDir))
                {
                    return false;
                }

                string shimText;
                try
                {
                    shimText = File.ReadAllText(cliPath, Encoding.UTF8);
                }
                catch
                {
                    return false;
                }

                Match match = NpmShimTargetPattern.Match(shimText);
                if (!match.Success)
                {
                    return false;
                }

                string relativeModule = match.Groups[1].Value;
                if (relativeModule.Contains(".."))
                {
                    return false;
                }

                string nodeModulesRoot = Path.GetFullPath(Path.Combine(shimDir, "node_modules"))
                    .TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
                string resolvedModule = Path.GetFullPath(Path.Combine(shimDir, relativeModule));
                if (!resolvedModule.StartsWith(nodeModulesRoot, StringComparison.OrdinalIgnoreCase) ||
                    !File.Exists(resolvedModule))
                {
                    return false;
                }

                string nodeExe = FindNodeExecutable(shimDir);
                if (string.IsNullOrEmpty(nodeExe))
                {
                    return false;
                }

                executable = nodeExe;
                args = new List<string>(cliArgs.Count + 1) { resolvedModule };
                args.AddRange(cliArgs);
                return true;
            }

            return false;
        }

        private static string FindNodeExecutable(string shimDir)
        {
            string localNode = Path.Combine(shimDir, "node.exe");
            if (File.Exists(localNode))
            {
                return localNode;
            }

            string pathVar = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
            foreach (string rawEntry in pathVar.Split(Path.PathSeparator))
            {
                string entry = rawEntry.Trim().Trim('"');
                if (string.IsNullOrEmpty(entry))
                {
                    continue;
                }

                try
                {
                    string candidate = Path.Combine(entry, "node.exe");
                    if (File.Exists(candidate))
                    {
                        return Path.GetFullPath(candidate);
                    }
                }
                catch
                {
                }
            }

            return null;
        }

        private static void ConfigureScopedEnvironment(
            ProcessStartInfo startInfo,
            string scope,
            string binaryStem,
            string targetExecutable,
            string originalCliPath,
            string isolatedTemp)
        {
            var env = startInfo.EnvironmentVariables;
            env.Clear();

            foreach (string key in PreservedEnvKeys)
            {
                string value = Environment.GetEnvironmentVariable(key);
                if (!string.IsNullOrEmpty(value))
                {
                    env[key] = value;
                }
            }

            env["TEMP"] = isolatedTemp;
            env["TMP"] = isolatedTemp;
            env["XDG_CACHE_HOME"] = isolatedTemp;
            env["PYTHONIOENCODING"] = "utf-8";
            env["PYTHONUTF8"] = "1";
            env["TEAMSYNC_ACTIVE_SCOPE"] = scope;
            env["NO_COLOR"] = "1";

            // Build a restricted PATH so child CLIs cannot reach unrelated tools (e.g. herdr)
            var allowedPathDirs = new List<string>();
            AddPathDir(allowedPathDirs, Path.GetDirectoryName(targetExecutable));
            AddPathDir(allowedPathDirs, Path.GetDirectoryName(originalCliPath));
            string systemRoot = Environment.GetEnvironmentVariable("SystemRoot");
            if (!string.IsNullOrEmpty(systemRoot))
            {
                AddPathDir(allowedPathDirs, Path.Combine(systemRoot, "System32"));
                AddPathDir(allowedPathDirs, systemRoot);
            }
            env["PATH"] = string.Join(Path.PathSeparator.ToString(), allowedPathDirs);

            // Optional strict per-scope subscription profile root (e.g. TEAMSYNC_CLI_PROFILES_DIR)
            string profilesRoot = Environment.GetEnvironmentVariable("TEAMSYNC_CLI_PROFILES_DIR");
            if (!string.IsNullOrEmpty(profilesRoot) && Path.IsPathRooted(profilesRoot))
            {
                string safeScopeDir = scope.StartsWith("publish:", StringComparison.Ordinal)
                    ? "user_" + scope.Substring("publish:".Length)
                    : scope.Replace(':', '_');
                string scopeRoot = Path.GetFullPath(Path.Combine(profilesRoot, safeScopeDir));
                string canonicalRoot = Path.GetFullPath(profilesRoot).TrimEnd(Path.DirectorySeparatorChar)
                    + Path.DirectorySeparatorChar;
                if (scopeRoot.StartsWith(canonicalRoot, StringComparison.OrdinalIgnoreCase))
                {
                    Directory.CreateDirectory(scopeRoot);
                    string claudeDir = Path.Combine(scopeRoot, "claude");
                    string codexDir = Path.Combine(scopeRoot, "codex");
                    string geminiDir = Path.Combine(scopeRoot, "gemini");
                    string profile = binaryStem.Equals("claude", StringComparison.OrdinalIgnoreCase) ? claudeDir
                        : binaryStem.Equals("codex", StringComparison.OrdinalIgnoreCase) ? codexDir : geminiDir;
                    Directory.CreateDirectory(profile);

                    env["CLAUDE_CONFIG_DIR"] = claudeDir;
                    env["CODEX_HOME"] = codexDir;
                    env["GEMINI_CLI_HOME"] = geminiDir;
                    env["HOME"] = profile;
                    env["USERPROFILE"] = profile;
                    env["HOMEDRIVE"] = Path.GetPathRoot(profile).TrimEnd(Path.DirectorySeparatorChar);
                    env["HOMEPATH"] = profile.Substring(env["HOMEDRIVE"].Length);
                    env["APPDATA"] = Path.Combine(profile, "appdata");
                    env["LOCALAPPDATA"] = Path.Combine(profile, "localappdata");
                    env["XDG_CONFIG_HOME"] = Path.Combine(profile, "config");
                    env["XDG_DATA_HOME"] = Path.Combine(profile, "data");
                    env["XDG_STATE_HOME"] = Path.Combine(profile, "state");
                }
            }
        }

        private static void AddPathDir(List<string> dirs, string dir)
        {
            if (string.IsNullOrEmpty(dir))
            {
                return;
            }

            string normalized = Path.GetFullPath(dir).TrimEnd(Path.DirectorySeparatorChar);
            foreach (string existing in dirs)
            {
                if (string.Equals(existing, normalized, StringComparison.OrdinalIgnoreCase))
                {
                    return;
                }
            }
            dirs.Add(normalized);
        }

        private static string BuildWindowsCommandLine(List<string> args)
        {
            var sb = new StringBuilder();
            for (int i = 0; i < args.Count; i++)
            {
                if (i > 0)
                {
                    sb.Append(' ');
                }
                sb.Append(QuoteWindowsArg(args[i]));
            }
            return sb.ToString();
        }

        private static string QuoteWindowsArg(string arg)
        {
            if (arg == null)
            {
                return "\"\"";
            }

            if (arg.Length == 0)
            {
                return "\"\"";
            }

            bool needsQuotes = false;
            foreach (char ch in arg)
            {
                if (ch == ' ' || ch == '\t' || ch == '\n' || ch == '\v' || ch == '"')
                {
                    needsQuotes = true;
                    break;
                }
            }

            if (!needsQuotes)
            {
                return arg;
            }

            var sb = new StringBuilder();
            sb.Append('"');
            int backslashes = 0;
            foreach (char ch in arg)
            {
                if (ch == '\\')
                {
                    backslashes++;
                }
                else if (ch == '"')
                {
                    sb.Append('\\', backslashes * 2 + 1);
                    sb.Append('"');
                    backslashes = 0;
                }
                else
                {
                    if (backslashes > 0)
                    {
                        sb.Append('\\', backslashes);
                        backslashes = 0;
                    }
                    sb.Append(ch);
                }
            }

            if (backslashes > 0)
            {
                sb.Append('\\', backslashes * 2);
            }

            sb.Append('"');
            return sb.ToString();
        }
    }
}
