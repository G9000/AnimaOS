use super::super::assets::Asset;

const RELEASE: &str = "https://github.com/0xShug0/audio.cpp/releases/download/v0.9.9";
pub(super) const MODEL: Asset = Asset {
    source: "https://huggingface.co/audio-cpp/Ming-3.0-TTS-0.5B-GGUF/resolve/2eb8d37c7f10672e69c8aa33091baa04c461b66c",
    name: "ming-3.0-tts-0.5b-q8_0.gguf",
    size: 1_742_280_896,
    digest: "fcf2aa25e8e9cf2065a936e506581735c64d6255fb7869f09fbb61a2dde09aa1",
};

const WINDOWS_X86_64: Asset = Asset {
    source: RELEASE,
    name: "audio-v0.9.9-bin-windows-x64-vulkan-portable.zip",
    size: 59_411_087,
    digest: "99e8a05111441e504b9c3df7a4f8c4a3d79abc3fd2c4ea14e50d09e11718295f",
};
const LINUX_AARCH64: Asset = Asset {
    source: RELEASE,
    name: "audio-v0.9.9-b583f2ff-bin-ubuntu-arm64-cpu-portable.tar.gz",
    size: 72_176_189,
    digest: "2cef85296b8cc5152357400adb50a09d502b7c413675816f798ee06f0da084de",
};
const MACOS_AARCH64: Asset = Asset {
    source: RELEASE,
    name: "audio-v0.9.9-bin-macos-arm64-metal.tar.gz",
    size: 46_786_811,
    digest: "bf02f66333e74a22cf30423e9780e4a00f6de9c61ca3236073895c3ef4098e25",
};
const MACOS_X86_64: Asset = Asset {
    source: RELEASE,
    name: "audio-v0.9.9-bin-macos-x64-cpu.tar.gz",
    size: 49_718_387,
    digest: "41bcd24b96cfc76e8e7fbe3622cbae846008826d15da76f737f89adffda185fc",
};
const LINUX_X86_64: Asset = Asset {
    source: RELEASE,
    name: "audio-v0.9.9-bin-ubuntu-x64-vulkan-portable.tar.gz",
    size: 95_517_504,
    digest: "6c01ed5f6a6a6add1d15978ed91f4e229f0f10bbaa7f4a7eb1dd98f7ad8a4564",
};

pub(super) fn platform(os: &str, arch: &str) -> &'static [Asset] {
    match (os, arch) {
        ("windows", "x86_64") => &[MODEL, WINDOWS_X86_64],
        ("linux", "aarch64") => &[MODEL, LINUX_AARCH64],
        ("macos", "aarch64") => &[MODEL, MACOS_AARCH64],
        ("macos", "x86_64") => &[MODEL, MACOS_X86_64],
        ("linux", "x86_64") => &[MODEL, LINUX_X86_64],
        _ => &[],
    }
}

pub(in crate::speech) fn pack() -> &'static [Asset] {
    platform(std::env::consts::OS, std::env::consts::ARCH)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_supported_platforms_offer_a_complete_pinned_pair() {
        for (os, arch) in [
            ("windows", "x86_64"),
            ("macos", "x86_64"),
            ("macos", "aarch64"),
            ("linux", "x86_64"),
            ("linux", "aarch64"),
        ] {
            let [model, runtime] = platform(os, arch) else {
                panic!("missing voice pack")
            };
            assert_eq!(model.name, MODEL.name);
            assert!(runtime.name.starts_with("audio-v0.9.9-"));
            assert_eq!(runtime.name.ends_with(".zip"), os == "windows");
            assert!(runtime.size < 100_000_000);
            for asset in [model, runtime] {
                assert_eq!(hex::decode(asset.digest).unwrap().len(), 32);
            }
        }
        assert!(platform("windows", "aarch64").is_empty());
        assert!(platform("unknown", "x86_64").is_empty());
    }
}
