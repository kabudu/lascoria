fn main() {
    #[cfg(target_os = "macos")]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=native/window_capture.m");
        println!("cargo:rerun-if-changed=native/window_accessibility.h");
        cc::Build::new()
            .file("native/window_capture.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("lascoria_window_capture");
        for framework in [
            "AppKit",
            "ApplicationServices",
            "CoreGraphics",
            "ScreenCaptureKit",
        ] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }
    tauri_build::build()
}
