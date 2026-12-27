use super::super::assets::Asset;

const SOURCE: &str = "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231";

pub(super) const MODEL: Asset = Asset {
    source: SOURCE,
    name: "onnx/model_quantized.onnx",
    size: 92_361_116,
    digest: "fbae9257e1e05ffc727e951ef9b9c98418e6d79f1c9b6b13bd59f5c9028a1478",
};
pub(super) const TOKENIZER: Asset = Asset {
    source: SOURCE,
    name: "tokenizer.json",
    size: 3497,
    digest: "77a02c8e164413299b4b4c403b14f8e0e1c1b727db4d46a09d6327b861060a34",
};
pub(super) const HEART: Asset = Asset {
    source: SOURCE,
    name: "voices/af_heart.bin",
    size: 522_240,
    digest: "d583ccff3cdca2f7fae535cb998ac07e9fcb90f09737b9a41fa2734ec44a8f0b",
};
pub(super) const MICHAEL: Asset = Asset {
    source: SOURCE,
    name: "voices/am_michael.bin",
    size: 522_240,
    digest: "1d1f21dd8da39c30705cd4c75d039d265e9bc4a2a93ed09bc9e1b1225eb95ba1",
};
pub(super) const EMMA: Asset = Asset {
    source: SOURCE,
    name: "voices/bf_emma.bin",
    size: 522_240,
    digest: "669fe0647f9dd04fcab92f1439a40eeb4c8b4ab1f82e4996fe3d918ce4a63b73",
};
pub(super) const GEORGE: Asset = Asset {
    source: SOURCE,
    name: "voices/bm_george.bin",
    size: 522_240,
    digest: "c4b235a4c1f2cd3b939fed08b899ce9385638b763f7b73a59616c4fc9bd6c9bc",
};
pub(in crate::speech) const PACK: [Asset; 6] = [MODEL, TOKENIZER, HEART, MICHAEL, EMMA, GEORGE];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pinned_size_includes_the_tokenizer_and_all_voices() {
        assert_eq!(PACK.iter().map(|file| file.size).sum::<usize>(), 94_453_573);
        assert!(PACK.iter().all(|file| file.digest.len() == 64));
    }
}
