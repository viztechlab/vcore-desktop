use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use anyhow::{anyhow, Result};
use rand::RngCore;
use sha2::{Digest, Sha256};

/// Derives a 32-byte AES-256 key from arbitrary secret material.
pub fn derive_key(secret: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(secret);
    let result = hasher.finalize();
    let mut key = [0u8; 32];
    key.copy_from_slice(&result);
    key
}

/// Encrypts `plaintext` with AES-256-GCM and encodes as `<nonce_hex>:<ciphertext_hex>`.
pub fn seal(key: &[u8; 32], plaintext: &[u8]) -> Result<String> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|e| anyhow!("cipher init: {e}"))?;
    let mut nonce_bytes = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(nonce, plaintext)
        .map_err(|e| anyhow!("encrypt failed: {e}"))?;
    Ok(format!("{}:{}", hex::encode(nonce_bytes), hex::encode(ciphertext)))
}

/// Decrypts `<nonce_hex>:<ciphertext_hex>` produced by [`seal`].
pub fn open(key: &[u8; 32], sealed: &str) -> Result<Vec<u8>> {
    let (nonce_hex, ct_hex) = sealed
        .split_once(':')
        .ok_or_else(|| anyhow!("invalid sealed payload format"))?;
    let nonce_bytes = hex::decode(nonce_hex)?;
    if nonce_bytes.len() != 12 {
        return Err(anyhow!("invalid nonce length"));
    }
    let ciphertext = hex::decode(ct_hex)?;
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|e| anyhow!("cipher init: {e}"))?;
    let nonce = Nonce::from_slice(&nonce_bytes);
    cipher
        .decrypt(nonce, ciphertext.as_ref())
        .map_err(|e| anyhow!("decrypt failed: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_aes_gcm() {
        let key = derive_key(b"vcore-test-master-secret");
        let sealed = seal(&key, b"sk-ant-secret-123").expect("seal");
        let plain = open(&key, &sealed).expect("open");
        assert_eq!(plain, b"sk-ant-secret-123");
    }
}
