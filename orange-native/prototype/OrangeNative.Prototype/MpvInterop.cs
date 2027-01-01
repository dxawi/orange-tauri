using System;
using System.Runtime.InteropServices;
using System.Text;

namespace OrangeNative.Prototype;

/// <summary>libmpv client + render API P/Invoke（D3D11 后端，mpv 0.42+ / client API 2.6+）。</summary>
internal static class Mpv
{
    private const string Dll = "libmpv-2.dll";

    // mpv_render_param_type
    public const int PARAM_INVALID = 0;
    public const int PARAM_API_TYPE = 1;
    public const int PARAM_FLIP_Y = 4;
    public const int PARAM_D3D11_INIT_PARAMS = 21;
    public const int PARAM_D3D11_FBO = 22;

    // mpv_format
    public const int FORMAT_STRING = 1;
    public const int FORMAT_FLAG = 3;
    public const int FORMAT_INT64 = 4;
    public const int FORMAT_DOUBLE = 5;

    [StructLayout(LayoutKind.Sequential)]
    public struct RenderParam { public int Type; public IntPtr Data; }

    [StructLayout(LayoutKind.Sequential)]
    public struct D3D11InitParams { public IntPtr Device; }

    [StructLayout(LayoutKind.Sequential)]
    public struct D3D11Fbo { public IntPtr Tex; }

    [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)]
    public static extern IntPtr mpv_create();

    [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)]
    public static extern int mpv_initialize(IntPtr ctx);

    [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)]
    public static extern void mpv_terminate_destroy(IntPtr ctx);

    [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)]
    public static extern int mpv_set_option_string(IntPtr ctx, string name, string value);

    [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)]
    public static extern int mpv_set_property_string(IntPtr ctx, string name, string value);

    [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)]
    public static extern int mpv_command(IntPtr ctx, IntPtr args); // const char**

    [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)]
    public static extern int mpv_get_property(IntPtr ctx, string name, int format, IntPtr data);

    [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)]
    public static extern IntPtr mpv_get_property_string(IntPtr ctx, string name);

    [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)]
    public static extern void mpv_free(IntPtr data);

    [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)]
    public static extern IntPtr mpv_error_string(int error);

    [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)]
    public static extern ulong mpv_client_api_version();

    [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)]
    public static extern int mpv_render_context_create(out IntPtr ctx, IntPtr mpv, RenderParam[] @params);

    [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)]
    public static extern void mpv_render_context_free(IntPtr ctx);

    [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)]
    public static extern ulong mpv_render_context_update(IntPtr ctx);

    [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)]
    public static extern int mpv_render_context_render(IntPtr ctx, RenderParam[] @params);

    [DllImport(Dll, CallingConvention = CallingConvention.Cdecl)]
    public static extern void mpv_render_context_report_swap(IntPtr ctx);

    public static string Error(int code)
    {
        var p = mpv_error_string(code);
        return p == IntPtr.Zero ? code.ToString() : Marshal.PtrToStringUTF8(p) ?? code.ToString();
    }

    public static void Command(IntPtr ctx, params string[] args)
    {
        var ptrs = new IntPtr[args.Length + 1];
        try
        {
            for (int i = 0; i < args.Length; i++)
                ptrs[i] = Marshal.StringToCoTaskMemUTF8(args[i]);
            ptrs[args.Length] = IntPtr.Zero;
            var arr = Marshal.AllocHGlobal(IntPtr.Size * ptrs.Length);
            try
            {
                Marshal.Copy(ptrs, 0, arr, ptrs.Length);
                int r = mpv_command(ctx, arr);
                if (r < 0) throw new InvalidOperationException($"mpv_command {args[0]}: {Error(r)}");
            }
            finally { Marshal.FreeHGlobal(arr); }
        }
        finally
        {
            foreach (var p in ptrs) if (p != IntPtr.Zero) Marshal.FreeCoTaskMem(p);
        }
    }

    public static double GetDouble(IntPtr ctx, string name, double fallback = 0)
    {
        double v = fallback;
        var p = Marshal.AllocHGlobal(8);
        try
        {
            if (mpv_get_property(ctx, name, FORMAT_DOUBLE, p) >= 0)
                v = BitConverter.Int64BitsToDouble(Marshal.ReadInt64(p));
        }
        finally { Marshal.FreeHGlobal(p); }
        return v;
    }

    public static long GetInt64(IntPtr ctx, string name, long fallback = 0)
    {
        long v = fallback;
        var p = Marshal.AllocHGlobal(8);
        try
        {
            if (mpv_get_property(ctx, name, FORMAT_INT64, p) >= 0)
                v = Marshal.ReadInt64(p);
        }
        finally { Marshal.FreeHGlobal(p); }
        return v;
    }

    public static bool GetFlag(IntPtr ctx, string name)
    {
        var p = Marshal.AllocHGlobal(4);
        try
        {
            return mpv_get_property(ctx, name, FORMAT_FLAG, p) >= 0 && Marshal.ReadInt32(p) != 0;
        }
        finally { Marshal.FreeHGlobal(p); }
    }

    public static string GetString(IntPtr ctx, string name)
    {
        var p = mpv_get_property_string(ctx, name);
        if (p == IntPtr.Zero) return "";
        try { return Marshal.PtrToStringUTF8(p) ?? ""; }
        finally { mpv_free(p); }
    }
}
