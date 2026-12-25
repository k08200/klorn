fn main() {
    // Declaring the app's commands generates one `allow-<command>` permission
    // each, so every capability must name the ones its windows may call
    // (capabilities/*.json): none is granted by default.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "show_banner",
            "get_shell_settings",
            "set_shell_settings",
            "set_tray_state",
            "toast_action_result",
            "copy_code",
            "enter_code",
            "chrome_control",
            "open_popout",
            "quick_hide",
            "quick_handoff",
        ]),
    ))
    .expect("failed to run tauri-build");
}
