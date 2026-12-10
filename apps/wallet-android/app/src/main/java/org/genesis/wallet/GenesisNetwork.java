package org.genesis.wallet;

import org.json.JSONObject;

import java.io.*;
import java.net.URL;
import java.math.BigInteger;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;

import javax.net.ssl.HttpsURLConnection;

public final class GenesisNetwork {

    public static final String ORIGIN =
        "https://reef-commit-jumping-nowhere.trycloudflare.com"\;

    public static final class Account {

        public final String balance;
        public final long height;

        Account(String balance,long height) {
            this.balance=balance;
            this.height=height;
        }
    }

    private static void check(
        boolean ok,String message
    ) throws IOException {

        if (!ok) throw new IOException(message);
    }

    public static Account getAccount(
        String address
    ) throws Exception {

        GenesisCrypto.validateAddress(address);

        URL url = new URL(
            ORIGIN+"/v1/accounts/"+address
        );

        HttpsURLConnection c =
            (HttpsURLConnection)url.openConnection();

        try {

            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(10000);
            c.setReadTimeout(10000);
            c.setUseCaches(false);

            c.setRequestProperty(
                "Accept","application/json"
            );

            check(
                c.getResponseCode()==200,
                "Account service unavailable"
            );

            ByteArrayOutputStream out =
                new ByteArrayOutputStream();

            try (
                InputStream in=c.getInputStream()
            ) {

                byte[] buf = new byte[2048];
                int n;

                while ((n=in.read(buf))!=-1) {

                    check(
                        out.size()+n<=65536,
                        "Account response too large"
                    );

                    out.write(buf,0,n);
                }
            }

            JSONObject json = new JSONObject(
                new String(
                    out.toByteArray(),
                    StandardCharsets.UTF_8
                )
            );

            check(
                Boolean.TRUE.equals(
                    json.get("online")
                ),
                "Node unavailable"
            );

            check(
                GenesisCrypto.CHAIN_ID.equals(
                    json.get("chainId")
                ),
                "Incorrect chain"
            );

            check(
                address.equals(json.get("address")),
                "Account address mismatch"
            );

            Object raw = json.get("balanceUnits");

            check(
                raw instanceof String,
                "Invalid balance type"
            );

            String units = (String)raw;

            check(
                units.length()<=16 &&
                units.matches("0|[1-9][0-9]*"),
                "Invalid balance"
            );

            BigInteger value = new BigInteger(units);

            check(
                value.compareTo(
                    new BigInteger(
                        "2100000000000000"
                    )
                )<=0,
                "Invalid supply"
            );

            Object h = json.get("height");

            check(
                h instanceof Integer ||
                h instanceof Long,
                "Invalid height"
            );

            long height = ((Number)h).longValue();

            check(
                height>=0 &&
                height<=9007199254740991L,
                "Invalid height"
            );

            check(
                json.get("tipHash") instanceof String &&
                json.getString("tipHash")
                    .matches("[0-9a-f]{64}"),
                "Invalid checkpoint"
            );

            return new Account(
                new BigDecimal(value,8)
                    .toPlainString(),
                height
            );

        } finally {

            c.disconnect();
        }
    }
}
