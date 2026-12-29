fn main() {
    // The icons are embedded in gauge.exe, so new artwork needs a rebuild.
    println!("cargo:rerun-if-changed=icons");
    tauri_build::build()
}
