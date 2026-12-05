package xyz.fz.weibo.client;

import com.sun.jna.FunctionMapper;
import com.sun.jna.Library;
import com.sun.jna.Memory;
import com.sun.jna.Native;
import com.sun.jna.Pointer;
import com.sun.jna.Structure;
import com.sun.jna.WString;
import com.sun.jna.ptr.IntByReference;
import com.sun.jna.ptr.PointerByReference;
import com.sun.jna.win32.W32APIOptions;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

final class Win32Native {

    static final int HANDLE_FLAG_INHERIT = 0x00000001;
    static final int STARTF_USESHOWWINDOW = 0x00000001;
    static final int STARTF_USESTDHANDLES = 0x00000100;
    static final short SW_HIDE = 0;
    static final int CREATE_UNICODE_ENVIRONMENT = 0x00000400;
    static final int CREATE_NO_WINDOW = 0x08000000;
    static final int DESKTOP_ACCESS = 0x01FF;
    static final int WAIT_OBJECT_0 = 0x00000000;
    static final int WAIT_TIMEOUT = 0x00000102;
    static final int ERROR_BROKEN_PIPE = 109;
    static final int STILL_ACTIVE = 259;

    private Win32Native() {}

    private static Map<String, Object> win32Options() {
        Map<String, Object> options = new HashMap<>(W32APIOptions.UNICODE_OPTIONS);
        FunctionMapper pascalMapper =
                (library, method) -> {
                    String name = method.getName();
                    return name.substring(0, 1).toUpperCase(Locale.ROOT) + name.substring(1);
                };
        options.put(Library.OPTION_FUNCTION_MAPPER, pascalMapper);
        return options;
    }

    interface Kernel32 extends Library {

        Kernel32 INSTANCE = Native.load("kernel32", Kernel32.class, win32Options());

        boolean createPipe(
                PointerByReference readPipe,
                PointerByReference writePipe,
                SecurityAttributes pipeAttributes,
                int size);

        boolean setHandleInformation(Pointer object, int mask, int flags);

        boolean createProcessW(
                WString applicationName,
                char[] commandLine,
                Pointer processAttributes,
                Pointer threadAttributes,
                boolean inheritHandles,
                int creationFlags,
                Memory environment,
                WString currentDirectory,
                StartupInfoW startupInfo,
                ProcessInformation processInformation);

        boolean readFile(
                Pointer file,
                byte[] buffer,
                int numberOfBytesToRead,
                IntByReference numberOfBytesRead,
                Pointer overlapped);

        boolean writeFile(
                Pointer file,
                byte[] buffer,
                int numberOfBytesToWrite,
                IntByReference numberOfBytesWritten,
                Pointer overlapped);

        int waitForSingleObject(Pointer handle, int milliseconds);

        boolean getExitCodeProcess(Pointer process, IntByReference exitCode);

        boolean terminateProcess(Pointer process, int exitCode);

        boolean closeHandle(Pointer object);

        int getLastError();
    }

    interface User32 extends Library {

        User32 INSTANCE = Native.load("user32", User32.class, win32Options());

        Pointer createDesktopW(
                WString desktop,
                Pointer device,
                Pointer devmode,
                int flags,
                int desiredAccess,
                Pointer securityAttributes);

        boolean closeDesktop(Pointer desktop);
    }

    @Structure.FieldOrder({"length", "securityDescriptor", "inheritHandle"})
    public static class SecurityAttributes extends Structure {

        public int length;
        public Pointer securityDescriptor;
        public int inheritHandle;

        public SecurityAttributes() {
            this.length = size();
        }
    }

    @Structure.FieldOrder({
        "cb",
        "reserved",
        "desktop",
        "title",
        "posX",
        "posY",
        "widthSize",
        "heightSize",
        "widthCountChars",
        "heightCountChars",
        "fillAttribute",
        "flags",
        "showWindow",
        "cbReserved2",
        "reserved2",
        "stdInput",
        "stdOutput",
        "stdError"
    })
    public static class StartupInfoW extends Structure {

        public int cb;
        public Pointer reserved;
        public WString desktop;
        public WString title;
        public int posX;
        public int posY;
        public int widthSize;
        public int heightSize;
        public int widthCountChars;
        public int heightCountChars;
        public int fillAttribute;
        public int flags;
        public short showWindow;
        public short cbReserved2;
        public Pointer reserved2;
        public Pointer stdInput;
        public Pointer stdOutput;
        public Pointer stdError;

        public StartupInfoW() {
            this.cb = size();
        }
    }

    @Structure.FieldOrder({"process", "thread", "processId", "threadId"})
    public static class ProcessInformation extends Structure {

        public Pointer process;
        public Pointer thread;
        public int processId;
        public int threadId;
    }

    static String buildCommandLine(List<String> command) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < command.size(); i++) {
            if (i > 0) {
                sb.append(' ');
            }
            sb.append(quoteArg(command.get(i)));
        }
        return sb.toString();
    }

    static String quoteArg(String arg) {
        if (arg == null || arg.isEmpty()) {
            return "\"\"";
        }
        boolean needsQuotes = false;
        for (int i = 0; i < arg.length(); i++) {
            char c = arg.charAt(i);
            if (c == ' ' || c == '\t' || c == '"') {
                needsQuotes = true;
                break;
            }
        }
        if (!needsQuotes) {
            return arg;
        }
        StringBuilder out = new StringBuilder(arg.length() + 4);
        out.append('"');
        int backslashes = 0;
        for (int i = 0; i < arg.length(); i++) {
            char c = arg.charAt(i);
            if (c == '\\') {
                backslashes++;
            } else if (c == '"') {
                for (int j = 0; j < backslashes * 2 + 1; j++) {
                    out.append('\\');
                }
                out.append('"');
                backslashes = 0;
            } else {
                for (int j = 0; j < backslashes; j++) {
                    out.append('\\');
                }
                backslashes = 0;
                out.append(c);
            }
        }
        for (int j = 0; j < backslashes * 2; j++) {
            out.append('\\');
        }
        out.append('"');
        return out.toString();
    }
}
