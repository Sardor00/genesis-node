package org.genesis.wallet;

import java.util.*;
import java.nio.*;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.security.GeneralSecurityException;

import javax.crypto.Cipher;
import javax.crypto.spec.SecretKeySpec;
import javax.crypto.spec.GCMParameterSpec;

import org.bouncycastle.crypto.generators.SCrypt;

public final class GenesisVault {

    private static final String CHAIN =
        GenesisCrypto.CHAIN_ID;

    private static final String KDF =
        "scrypt-N32768-r8-p1";

    private static final String CIPHER =
        "aes-256-gcm";

    private static final byte[] PKCS8 =
        GenesisCrypto.fromHex(
            "302e020100300506032b657004220420"
        );

    private static final Set<String> FIELDS =
        new HashSet<>(Arrays.asList(
            "version","chainId","address",
            "kdf","cipher","salt","iv",
            "tag","ciphertext"
        ));

    private GenesisVault() {}

    private static void require(
        boolean ok, String message
    ) {
        if (!ok)
            throw new IllegalArgumentException(message);
    }

    private static byte[] random(int length) {

        byte[] result = new byte[length];

        new SecureRandom().nextBytes(result);

        return result;
    }

    private static byte[] derive(
        char[] password, byte[] salt
    ) {

        require(
            password != null &&
            password.length <= 1024,
            "Invalid password length"
        );

        ByteBuffer buffer =
            StandardCharsets.UTF_8.encode(
                CharBuffer.wrap(password)
            );

        byte[] encoded =
            new byte[buffer.remaining()];

        buffer.get(encoded);

        try {

            require(
                encoded.length <= 1024,
                "Password too large"
            );

            return SCrypt.generate(
                encoded,salt,32768,8,1,32
            );

        } finally {

            Arrays.fill(encoded,(byte)0);

            if (buffer.hasArray())
                Arrays.fill(
                    buffer.array(),(byte)0
                );
        }
    }

    private static byte[] aad(String address) {

        return (
            "GENESIS-WALLET-VAULT-V1:" +
            CHAIN + ":" + address
        ).getBytes(StandardCharsets.UTF_8);
    }

    private static void validate(Properties p) {

        require(
            p != null &&
            p.stringPropertyNames().equals(FIELDS),
            "Invalid vault fields"
        );

        require(
            "1".equals(p.getProperty("version")) &&
            CHAIN.equals(p.getProperty("chainId")) &&
            KDF.equals(p.getProperty("kdf")) &&
            CIPHER.equals(p.getProperty("cipher")),
            "Unsupported vault format"
        );

        GenesisCrypto.validateAddress(
            p.getProperty("address")
        );

        require(
            p.getProperty("salt")
                .matches("[0-9a-f]{64}") &&
            p.getProperty("iv")
                .matches("[0-9a-f]{24}") &&
            p.getProperty("tag")
                .matches("[0-9a-f]{32}") &&
            p.getProperty("ciphertext")
                .matches("([0-9a-f]{2}){1,512}"),
            "Invalid encrypted vault"
        );
    }

    public static Properties encrypt(
        byte[] seed, char[] password
    ) throws GeneralSecurityException {

        require(
            seed != null && seed.length == 32,
            "Invalid Ed25519 seed"
        );

        require(
            password != null &&
            password.length >= 12,
            "Use at least 12 password characters"
        );

        String address = GenesisCrypto.address(
            GenesisCrypto.publicKeyHex(seed)
        );

        byte[] salt = random(32);
        byte[] iv = random(12);

        byte[] key = derive(password,salt);

        byte[] plain = new byte[48];

        try {

            System.arraycopy(
                PKCS8,0,plain,0,PKCS8.length
            );

            System.arraycopy(
                seed,0,plain,PKCS8.length,32
            );

            Cipher cipher = Cipher.getInstance(
                "AES/GCM/NoPadding"
            );

            cipher.init(
                Cipher.ENCRYPT_MODE,
                new SecretKeySpec(key,"AES"),
                new GCMParameterSpec(128,iv)
            );

            cipher.updateAAD(aad(address));

            byte[] encrypted =
                cipher.doFinal(plain);

            int end = encrypted.length - 16;

            Properties vault = new Properties();

            vault.setProperty("version","1");
            vault.setProperty("chainId",CHAIN);
            vault.setProperty("address",address);
            vault.setProperty("kdf",KDF);
            vault.setProperty("cipher",CIPHER);

            vault.setProperty(
                "salt",GenesisCrypto.hex(salt)
            );

            vault.setProperty(
                "iv",GenesisCrypto.hex(iv)
            );

            vault.setProperty(
                "ciphertext",
                GenesisCrypto.hex(
                    Arrays.copyOf(encrypted,end)
                )
            );

            vault.setProperty(
                "tag",
                GenesisCrypto.hex(
                    Arrays.copyOfRange(
                        encrypted,end,encrypted.length
                    )
                )
            );

            validate(vault);

            return vault;

        } finally {

            Arrays.fill(key,(byte)0);
            Arrays.fill(plain,(byte)0);

        }
    }

    public static Properties create(char[] password)
        throws GeneralSecurityException {

        byte[] seed = GenesisCrypto.newSeed();

        try {

            return encrypt(seed,password);

        } finally {

            Arrays.fill(seed,(byte)0);

        }
    }

    public static byte[] unlock(
        Properties vault, char[] password
    ) throws GeneralSecurityException {

        validate(vault);

        String address =
            vault.getProperty("address");

        byte[] salt = GenesisCrypto.fromHex(
            vault.getProperty("salt")
        );

        byte[] iv = GenesisCrypto.fromHex(
            vault.getProperty("iv")
        );

        byte[] encrypted = GenesisCrypto.fromHex(
            vault.getProperty("ciphertext") +
            vault.getProperty("tag")
        );

        byte[] key = derive(password,salt);
        byte[] plain = null;

        try {

            Cipher cipher = Cipher.getInstance(
                "AES/GCM/NoPadding"
            );

            cipher.init(
                Cipher.DECRYPT_MODE,
                new SecretKeySpec(key,"AES"),
                new GCMParameterSpec(128,iv)
            );

            cipher.updateAAD(aad(address));

            plain = cipher.doFinal(encrypted);

            require(
                plain.length == 48 &&
                MessageDigestEqual(
                    Arrays.copyOf(plain,16),PKCS8
                ),
                "Unsupported private key encoding"
            );

            byte[] seed = Arrays.copyOfRange(
                plain,16,48
            );

            boolean success = false;

            try {

                require(
                    address.equals(
                        GenesisCrypto.address(
                            GenesisCrypto.publicKeyHex(seed)
                        )
                    ),
                    "Wallet address mismatch"
                );

                success = true;

                return seed;

            } finally {

                if (!success)
                    Arrays.fill(seed,(byte)0);

            }

        } finally {

            Arrays.fill(key,(byte)0);

            if (plain != null)
                Arrays.fill(plain,(byte)0);

        }
    }

    private static boolean MessageDigestEqual(
        byte[] a, byte[] b
    ) {
        return java.security.MessageDigest
            .isEqual(a,b);
    }
}
