#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if let Some(code) = vcore_server::run_ssh_askpass_cli() {
        std::process::exit(code);
    }
    let args: Vec<String> = std::env::args().collect();
    if let Some(code) = vcore_server::git_credentials::run_helper_cli(&args) {
        std::process::exit(code);
    }
    vcore_cowork_desktop_lib::run();
}
