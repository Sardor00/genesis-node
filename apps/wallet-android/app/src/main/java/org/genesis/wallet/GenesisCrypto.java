package org.genesis.wallet;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.math.BigInteger;
import java.util.Arrays;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;

import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters;
import org.bouncycastle.crypto.signers.Ed25519Signer;

public final class GenesisCrypto {

    public static final String CHAIN_ID =
        "GENESIS-V4-TESTNET-1";

    private static final long SAFE =
        9007199254740991L;

    private static final BigInteger MAX =
        new BigInteger("2100000000000000");

    private GenesisCrypto() {}

    private static void require(
        boolean ok, String message
    ) {
        if (!ok)
            throw new IllegalArgumentException(message);
    }

    public static byte[] newSeed() {
        byte[] seed = new byte[32];
        new SecureRandom().nextBytes(seed);
        return seed;
    }

    public static String hex(byte[] data) {
        char[] digits =
            "0123456789abcdef".toCharArray();

        char[] out = new char[data.length * 2];

        for (int i = 0; i < data.length; i++) {
            int x = data[i] & 255;
            out[i*2] = digits[x >>> 4];
            out[i*2+1] = digits[x & 15];
        }

        return new String(out);
    }

    public static byte[] fromHex(String s) {
        require(
            s != null &&
            s.matches("(?i)([0-9a-f]{2})+"),
            "Invalid hex"
        );

        byte[] out = new byte[s.length()/2];

        for (int i = 0; i < out.length; i++)
            out[i] = (byte) Integer.parseInt(
                s.substring(2*i,2*i+2),16
            );

        return out;
    }

    private static byte[] sha(byte[] b) {
        try {
            return MessageDigest
                .getInstance("SHA-256")
                .digest(b);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private static byte[] ascii(String s) {
        return s.getBytes(
            StandardCharsets.US_ASCII
        );
    }

    private static String upper(byte[] b) {
        return hex(b).toUpperCase(Locale.ROOT);
    }

    public static String publicKeyHex(byte[] seed) {

        require(
            seed != null && seed.length == 32,
            "Invalid seed length"
        );

        return upper(
            new Ed25519PrivateKeyParameters(seed,0)
                .generatePublicKey().getEncoded()
        );
    }

    public static String address(String pub) {

        require(
            pub != null &&
            pub.matches("[A-F0-9]{64}"),
            "Invalid public key"
        );

        String prefix = "TGEN4" + upper(
            Arrays.copyOf(sha(fromHex(pub)),20)
        );

        return prefix + upper(
            Arrays.copyOf(sha(ascii(prefix)),4)
        );
    }

    public static void validateAddress(String s) {

        require(
            s != null &&
            s.matches("TGEN4[A-F0-9]{48}"),
            "Invalid address"
        );

        require(
            s.substring(45).equals(
                upper(Arrays.copyOf(
                    sha(ascii(s.substring(0,45))),4
                ))
            ),
            "Invalid checksum"
        );
    }

    private static BigInteger units(String s) {

        require(
            s != null &&
            s.length() <= 16 &&
            s.matches("0|[1-9][0-9]*"),
            "Invalid units"
        );

        BigInteger n = new BigInteger(s);

        require(
            n.compareTo(MAX) <= 0,
            "Above max supply"
        );

        return n;
    }

    public static String parseGEN(String s) {

        require(
            s != null &&
            s.length() <= 32 &&
            s.matches(
                "(0|[1-9][0-9]*)(\\.[0-9]{1,8})?"
            ),
            "Invalid amount"
        );

        String[] p = s.split("\\.");

        String fraction = (
            (p.length == 2 ? p[1] : "") +
            "00000000"
        ).substring(0,8);

        BigInteger n = new BigInteger(p[0])
            .multiply(BigInteger.valueOf(100000000L))
            .add(new BigInteger(fraction));

        require(
            n.compareTo(MAX) <= 0,
            "Above max supply"
        );

        return n.toString();
    }

    // Restricted GENESIS transaction serializer.

    private static String canonical(
        Map<String,Object> map
    ) {

        StringBuilder out = new StringBuilder("{");

        boolean first = true;

        for (Map.Entry<String,Object> e :
                new TreeMap<>(map).entrySet()) {

            if (!first) out.append(',');

            first = false;

            out.append('"')
                .append(e.getKey())
                .append("\":");

            Object v = e.getValue();

            if (v instanceof String) {

                String s = (String)v;

                require(
                    s.matches("[A-Za-z0-9-]+"),
                    "Invalid field"
                );

                out.append('"')
                    .append(s)
                    .append('"');

            } else if (v instanceof Long) {

                long n = (Long)v;

                require(
                    n >= 0 && n <= SAFE,
                    "Unsafe number"
                );

                out.append(n);

            } else {

                throw new IllegalArgumentException(
                    "Invalid field type"
                );
            }
        }

        return out.append('}').toString();
    }

    private static byte[] payload(
        String domain,String json
    ) {
        return (domain+'\0'+json)
            .getBytes(StandardCharsets.UTF_8);
    }

    public static String signTransaction(
        byte[] seed,
        String recipient,
        String amountUnits,
        String feeUnits,
        long nonce,
        long timestamp
    ) {

        validateAddress(recipient);

        BigInteger amount = units(amountUnits);
        BigInteger fee = units(feeUnits);

        require(
            amount.signum() > 0 &&
            amount.add(fee).compareTo(MAX) <= 0,
            "Invalid amount/fee"
        );

        require(
            nonce > 0 && nonce <= SAFE &&
            timestamp >= 0 && timestamp <= SAFE,
            "Invalid nonce/timestamp"
        );

        String pub = publicKeyHex(seed);

        Map<String,Object> tx = new TreeMap<>();

        tx.put("version",4L);
        tx.put("chainId",CHAIN_ID);
        tx.put("sender",address(pub));
        tx.put("senderPublicKey",pub);
        tx.put("recipient",recipient);
        tx.put("amountUnits",amountUnits);
        tx.put("feeUnits",feeUnits);
        tx.put("nonce",nonce);
        tx.put("timestamp",timestamp);

        byte[] msg = payload(
            "GENESIS-V4-TX-SIGN",
            canonical(tx)
        );

        Ed25519Signer signer = new Ed25519Signer();

        signer.init(
            true,
            new Ed25519PrivateKeyParameters(seed,0)
        );

        signer.update(msg,0,msg.length);

        tx.put(
            "signature",
            hex(signer.generateSignature())
        );

        String json = canonical(tx);

        require(
            json.getBytes(StandardCharsets.UTF_8)
                .length <= 4096,
            "Transaction too large"
        );

        return json;
    }

    public static String transactionId(String json) {

        return hex(sha(payload(
            "GENESIS-V4-TX-ID",json
        )));
    }
}
