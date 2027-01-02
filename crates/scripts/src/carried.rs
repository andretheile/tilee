//! The scripts that come with the hub, for the charts that a tile draws most: a hub that reaches no code host, such as one at
//! home without internet, has them all the same. They are the files that jsDelivr has at these paths, unchanged, and
//! everything else about them is as with a script that was fetched. `workspace-template` tells the builder of them.

/// A path at jsDelivr, and the file there.
const CARRIED: [(&str, &[u8]); 2] = [
    ("/npm/chart.js@4.5.1/dist/chart.umd.min.js", include_bytes!("../carried/chart.umd.min.js")),
    // For a chart whose axis is the time, which Chart.js draws only with an adapter.
    ("/npm/chartjs-adapter-date-fns@3.0.0/dist/chartjs-adapter-date-fns.bundle.min.js", include_bytes!("../carried/chartjs-adapter-date-fns.bundle.min.js")),
];

pub fn carried(path: &str) -> Option<&'static [u8]> {
    CARRIED.iter().find(|(at, _)| *at == path).map(|(_, script)| *script)
}

#[cfg(test)]
mod tests {
    use tilee_rules::hash::sha256;

    use super::*;

    #[test]
    fn the_builder_is_told_of_each_and_each_is_the_file_of_its_package() {
        let manual = [include_str!("../../../workspace-template/AGENTS.md"), include_str!("../../../workspace-template/manual/phone.md")].concat();
        let sums = ["48444a82d4edcb5bec0f1965faacdde18d9c17db3063d042abada2f705c9f54a", "ea7ab30d26c38dcf1f2d26bb43e73a94537b58f1906f55e1a546dd09321b5615"];
        for ((path, script), sum) in CARRIED.iter().zip(sums) {
            assert!(manual.contains(&format!("https://cdn.jsdelivr.net{path}")), "{path}");
            assert_eq!(sha256(script), sum, "{path}");
        }
    }
}
