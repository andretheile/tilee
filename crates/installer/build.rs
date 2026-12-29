//! On Windows the program carries its icon, its name and its version, which Windows shows when somebody opens it.

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=package/tilee.ico");
    println!("cargo:rerun-if-env-changed=TILEE_VERSION");
    #[cfg(windows)]
    {
        let version = std::env::var("TILEE_VERSION").unwrap_or_else(|_| "0.0.0".to_owned());
        let mut resource = winresource::WindowsResource::new();
        resource
            .set("ProductName", "Tilee Server")
            .set("FileDescription", "Tilee Server")
            .set("LegalCopyright", "Apache-2.0")
            .set("ProductVersion", &version)
            .set("FileVersion", &version)
            .set_icon("package/tilee.ico");
        resource.compile().expect("the program's icon and name");
    }
}
