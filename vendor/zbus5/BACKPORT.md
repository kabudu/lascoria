# Temporary Linux compatibility backport

The MIT-licensed library source, licence, readme and normalized manifest come from crates.io zbus 5.19.0 (crate SHA-256 5db4be7c075cb421e4b7ee645541604239bd243ba7c357511f4ff3a74b555907). Non-library targets were omitted, publishing disabled and punctuation normalized.

The 5.x keyring, notification and AT-SPI dependency paths cannot use zbus 6 directly. For RUSTSEC-2026-0724, the 5.x serde decoder consumes unknown header variants, rejects reserved field zero and drops unsupported flag bits while preserving known flags. See src/message/{field_code,fields,header,mod}.rs. The upstream 6.9 parser uses a different implementation.

Run `cargo test --manifest-path vendor/zbus5/Cargo.toml --lib header_extensions` in a disposable copy. The release audit verifies the local source digest and keeps reporting registry copies and other advisories. Remove both Cargo patches, the source pin and this directory when all consumers can use fixed registry versions.
