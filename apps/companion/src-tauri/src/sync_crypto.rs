use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use chacha20poly1305::{
    aead::{Aead, KeyInit, Payload},
    ChaCha20Poly1305, Nonce,
};
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use hkdf::Hkdf;
use rand::{rngs::OsRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use x25519_dalek::{PublicKey as X25519PublicKey, StaticSecret as X25519StaticSecret};

pub const SYNC_HKDF_SALT: &[u8] = b"nexus-lan-sync-salt-v1";
pub const SYNC_HKDF_INFO: &[u8] = b"nexus-lan-sync-aead-v1";
pub const MAX_TIMESTAMP_SKEW_MS: i64 = 5 * 60 * 1000;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceSyncKeypair {
    pub ed25519_priv_b64: String,
    pub ed25519_pub_b64: String,
    pub x25519_priv_b64: String,
    pub x25519_pub_b64: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncryptedSyncEnvelope {
    pub v: u8,
    pub sender_device_id: String,
    pub timestamp_ms: u64,
    pub nonce_b64: String,
    pub ciphertext_b64: String,
    pub signature_b64: String,
}

pub fn generate_device_sync_keypair() -> DeviceSyncKeypair {
    let mut ed_bytes = [0u8; 32];
    let mut x_bytes = [0u8; 32];
    OsRng.fill_bytes(&mut ed_bytes);
    OsRng.fill_bytes(&mut x_bytes);

    let ed_signing = SigningKey::from_bytes(&ed_bytes);
    let ed_verifying = ed_signing.verifying_key();
    let x_secret = X25519StaticSecret::from(x_bytes);
    let x_public = X25519PublicKey::from(&x_secret);

    DeviceSyncKeypair {
        ed25519_priv_b64: BASE64.encode(ed_bytes),
        ed25519_pub_b64: BASE64.encode(ed_verifying.to_bytes()),
        x25519_priv_b64: BASE64.encode(x_bytes),
        x25519_pub_b64: BASE64.encode(x_public.to_bytes()),
    }
}

pub fn decode_32(b64: &str) -> Result<[u8; 32], String> {
    let bytes = BASE64
        .decode(b64.trim())
        .map_err(|e| format!("Invalid Base64 key: {e}"))?;
    let arr: [u8; 32] = bytes
        .try_into()
        .map_err(|_| "Expected 32-byte key".to_string())?;
    Ok(arr)
}

pub fn derive_sync_aead_key(
    my_x25519_priv: &[u8; 32],
    peer_x25519_pub: &[u8; 32],
) -> Result<[u8; 32], String> {
    let secret = X25519StaticSecret::from(*my_x25519_priv);
    let peer_pub = X25519PublicKey::from(*peer_x25519_pub);
    let shared = secret.diffie_hellman(&peer_pub);

    let hk = Hkdf::<Sha256>::new(Some(SYNC_HKDF_SALT), shared.as_bytes());
    let mut okm = [0u8; 32];
    hk.expand(SYNC_HKDF_INFO, &mut okm)
        .map_err(|_| "HKDF expansion failed".to_string())?;
    Ok(okm)
}

/// Canonical signing digest matched byte-for-byte in TS `syncCrypto.ts`:
/// SHA256(utf8(senderDeviceId) || uint64BE(timestampMs) || nonce(12) || ciphertext)
pub fn compute_envelope_signature_digest(
    sender_device_id: &str,
    timestamp_ms: u64,
    nonce: &[u8; 12],
    ciphertext: &[u8],
) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(sender_device_id.as_bytes());
    hasher.update(timestamp_ms.to_be_bytes());
    hasher.update(nonce);
    hasher.update(ciphertext);
    let digest = hasher.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

pub fn sign_pairing_proof(
    device_id: &str,
    token: &str,
    x25519_pub_b64: &str,
    ed25519_priv_b64: &str,
) -> Result<String, String> {
    let ed_priv = decode_32(ed25519_priv_b64)?;
    let signing = SigningKey::from_bytes(&ed_priv);
    let mut hasher = Sha256::new();
    hasher.update(format!("nexus-pair-v1:{device_id}:{token}:{x25519_pub_b64}").as_bytes());
    let msg = hasher.finalize();
    let sig = signing.sign(&msg);
    Ok(BASE64.encode(sig.to_bytes()))
}

pub fn verify_pairing_proof(
    device_id: &str,
    token: &str,
    x25519_pub_b64: &str,
    ed25519_pub_b64: &str,
    signature_b64: &str,
) -> bool {
    let Ok(ed_pub) = decode_32(ed25519_pub_b64) else {
        return false;
    };
    let Ok(verifying) = VerifyingKey::from_bytes(&ed_pub) else {
        return false;
    };
    let Ok(sig_bytes) = BASE64.decode(signature_b64.trim()) else {
        return false;
    };
    let Ok(sig_arr): Result<[u8; 64], _> = sig_bytes.try_into() else {
        return false;
    };
    let sig = Signature::from_bytes(&sig_arr);
    let mut hasher = Sha256::new();
    hasher.update(format!("nexus-pair-v1:{device_id}:{token}:{x25519_pub_b64}").as_bytes());
    let msg = hasher.finalize();
    verifying.verify(&msg, &sig).is_ok()
}

pub fn encrypt_sync_envelope_with_nonce(
    sender_device_id: &str,
    my_ed25519_priv_b64: &str,
    my_x25519_priv_b64: &str,
    peer_x25519_pub_b64: &str,
    plaintext: &[u8],
    timestamp_ms: u64,
    nonce: [u8; 12],
) -> Result<EncryptedSyncEnvelope, String> {
    let ed_priv = decode_32(my_ed25519_priv_b64)?;
    let x_priv = decode_32(my_x25519_priv_b64)?;
    let peer_x_pub = decode_32(peer_x25519_pub_b64)?;

    let key = derive_sync_aead_key(&x_priv, &peer_x_pub)?;
    let cipher = ChaCha20Poly1305::new((&key).into());
    let aad_str = format!("{sender_device_id}:{timestamp_ms}");
    let ciphertext = cipher
        .encrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: plaintext,
                aad: aad_str.as_bytes(),
            },
        )
        .map_err(|_| "ChaCha20-Poly1305 encryption failed".to_string())?;

    let digest = compute_envelope_signature_digest(sender_device_id, timestamp_ms, &nonce, &ciphertext);
    let signing = SigningKey::from_bytes(&ed_priv);
    let sig = signing.sign(&digest);

    Ok(EncryptedSyncEnvelope {
        v: 1,
        sender_device_id: sender_device_id.to_string(),
        timestamp_ms,
        nonce_b64: BASE64.encode(nonce),
        ciphertext_b64: BASE64.encode(ciphertext),
        signature_b64: BASE64.encode(sig.to_bytes()),
    })
}

pub fn encrypt_sync_envelope(
    sender_device_id: &str,
    my_ed25519_priv_b64: &str,
    my_x25519_priv_b64: &str,
    peer_x25519_pub_b64: &str,
    plaintext: &[u8],
    timestamp_ms: u64,
) -> Result<EncryptedSyncEnvelope, String> {
    let mut nonce = [0u8; 12];
    OsRng.fill_bytes(&mut nonce);
    encrypt_sync_envelope_with_nonce(
        sender_device_id,
        my_ed25519_priv_b64,
        my_x25519_priv_b64,
        peer_x25519_pub_b64,
        plaintext,
        timestamp_ms,
        nonce,
    )
}

pub fn decrypt_and_verify_sync_envelope(
    envelope: &EncryptedSyncEnvelope,
    my_x25519_priv_b64: &str,
    peer_ed25519_pub_b64: &str,
    peer_x25519_pub_b64: &str,
    now_ms: u64,
) -> Result<Vec<u8>, String> {
    if envelope.v != 1 {
        return Err("Unsupported sync envelope version".to_string());
    }

    let skew = (now_ms as i64 - envelope.timestamp_ms as i64).abs();
    if skew > MAX_TIMESTAMP_SKEW_MS {
        return Err(format!(
            "Clock skew exceeded ({}s > {}s). Check device clocks.",
            skew / 1000,
            MAX_TIMESTAMP_SKEW_MS / 1000
        ));
    }

    let nonce_vec = BASE64
        .decode(envelope.nonce_b64.trim())
        .map_err(|e| format!("Invalid nonce base64: {e}"))?;
    let nonce: [u8; 12] = nonce_vec
        .try_into()
        .map_err(|_| "Invalid 12-byte nonce length".to_string())?;

    let ciphertext = BASE64
        .decode(envelope.ciphertext_b64.trim())
        .map_err(|e| format!("Invalid ciphertext base64: {e}"))?;
    let sig_vec = BASE64
        .decode(envelope.signature_b64.trim())
        .map_err(|e| format!("Invalid signature base64: {e}"))?;
    let sig_arr: [u8; 64] = sig_vec
        .try_into()
        .map_err(|_| "Invalid 64-byte signature length".to_string())?;

    let peer_ed_pub = decode_32(peer_ed25519_pub_b64)?;
    let verifying = VerifyingKey::from_bytes(&peer_ed_pub)
        .map_err(|_| "Invalid peer Ed25519 public key".to_string())?;
    let digest = compute_envelope_signature_digest(
        &envelope.sender_device_id,
        envelope.timestamp_ms,
        &nonce,
        &ciphertext,
    );
    verifying
        .verify(&digest, &Signature::from_bytes(&sig_arr))
        .map_err(|_| "Invalid Ed25519 envelope signature".to_string())?;

    let x_priv = decode_32(my_x25519_priv_b64)?;
    let peer_x_pub = decode_32(peer_x25519_pub_b64)?;
    let key = derive_sync_aead_key(&x_priv, &peer_x_pub)?;
    let cipher = ChaCha20Poly1305::new((&key).into());
    let aad_str = format!("{}:{}", envelope.sender_device_id, envelope.timestamp_ms);

    cipher
        .decrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: &ciphertext,
                aad: aad_str.as_bytes(),
            },
        )
        .map_err(|_| "ChaCha20-Poly1305 decryption failed".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_js_cross_runtime_vector_byte_for_byte() {
        let phone_ed_priv = [0x11u8; 32];
        let phone_x_priv = [0x22u8; 32];
        let laptop_ed_priv = [0x33u8; 32];
        let laptop_x_priv = [0x44u8; 32];
        let fixed_nonce: [u8; 12] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

        let phone_ed_pub = SigningKey::from_bytes(&phone_ed_priv).verifying_key().to_bytes();
        let phone_x_pub = X25519PublicKey::from(&X25519StaticSecret::from(phone_x_priv)).to_bytes();
        let laptop_ed_pub = SigningKey::from_bytes(&laptop_ed_priv).verifying_key().to_bytes();
        let laptop_x_pub = X25519PublicKey::from(&X25519StaticSecret::from(laptop_x_priv)).to_bytes();

        assert_eq!(
            BASE64.encode(phone_ed_pub),
            "0EqyMnQrtKs6E2i9RhXk5tAiSrcaAWuvhSCjMsl3hzc="
        );
        assert_eq!(
            BASE64.encode(phone_x_pub),
            "D6poTtKIZ7l/Smot7l34zpdOdrcBjj8iocTPJnhXDyA="
        );
        assert_eq!(
            BASE64.encode(laptop_ed_pub),
            "F8t5+ytBIPKx7GXkGY1uCLKOgT/rAeSkAIObheGAgM4="
        );
        assert_eq!(
            BASE64.encode(laptop_x_pub),
            "/y7kVgHsG2cxDHeQQEWFrmlzMe7hwfjPJBlzHB//Pms="
        );

        let key = derive_sync_aead_key(&phone_x_priv, &laptop_x_pub).unwrap();
        assert_eq!(
            hex::encode(key),
            "e59ab79b22ad4aa8e6ff1cb8305bd2822a36caf18c4db16089b3ad7a99db239d"
        );

        let envelope = encrypt_sync_envelope_with_nonce(
            "dev_android_vector",
            &BASE64.encode(phone_ed_priv),
            &BASE64.encode(phone_x_priv),
            &BASE64.encode(laptop_x_pub),
            br#"{"vector":"nexus-phase2b-v1"}"#,
            1765584000000,
            fixed_nonce,
        )
        .unwrap();

        assert_eq!(envelope.nonce_b64, "AQIDBAUGBwgJCgsM");
        assert_eq!(
            envelope.ciphertext_b64,
            "UV2ccFlrt5y+RO3p0Gz4Bi/6790klBVMAQ/yzSnnIYhJE6okXBlW+EKrG3CG"
        );
        assert_eq!(
            envelope.signature_b64,
            "n597uZ2F+6sOk+GU2PgPKfnjnXihmrZp9UreogcKxk7MwBwAyXSMvhAkmppe13q8MHV+kF/JeegN+3P1Lr6RBQ=="
        );

        let decrypted = decrypt_and_verify_sync_envelope(
            &envelope,
            &BASE64.encode(laptop_x_priv),
            &BASE64.encode(phone_ed_pub),
            &BASE64.encode(phone_x_pub),
            1765584000000,
        )
        .unwrap();
        assert_eq!(
            String::from_utf8(decrypted).unwrap(),
            r#"{"vector":"nexus-phase2b-v1"}"#
        );
    }
}
