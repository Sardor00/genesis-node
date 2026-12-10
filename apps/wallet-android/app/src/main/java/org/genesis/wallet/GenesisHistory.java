package org.genesis.wallet;

import org.json.JSONObject;
import org.json.JSONArray;

import java.io.*;
import java.net.URL;
import java.math.BigInteger;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;

import javax.net.ssl.HttpsURLConnection;

public final class GenesisHistory {

    private static final int MAX_BYTES =
        5 * 1024 * 1024;

    public static final class Result {

        public final long height;
        public final String exportedAt;

        public final ArrayList<JSONObject> entries =
            new ArrayList<>();

        Result(long height,String exportedAt) {
            this.height=height;
            this.exportedAt=exportedAt;
        }
    }

    private static void check(
        boolean ok,String message
    ) throws IOException {

        if(!ok)
            throw new IOException(message);
    }

    private static long integer(Object value)
        throws IOException {

        check(
            value instanceof Integer ||
            value instanceof Long,
            "Invalid integer"
        );

        long n=((Number)value).longValue();

        check(
            n>=0 && n<=9007199254740991L,
            "Unsafe integer"
        );

        return n;
    }

    public static String formatGEN(Object raw)
        throws IOException {

        check(
            raw instanceof String,
            "Invalid amount type"
        );

        String value=(String)raw;

        check(
            value.length()<=16 &&
            value.matches("0|[1-9][0-9]*"),
            "Invalid atomic units"
        );

        BigInteger units=new BigInteger(value);

        check(
            units.compareTo(
                new BigInteger("2100000000000000")
            )<=0,
            "Invalid amount"
        );

        return new BigDecimal(units,8)
            .toPlainString();
    }

    public static Result fetch(String address)
        throws Exception {

        GenesisCrypto.validateAddress(address);

        URL url=new URL(
            GenesisNetwork.ORIGIN+
            "/data/live-blockchain.json"
        );

        HttpsURLConnection c=
            (HttpsURLConnection)url.openConnection();

        try {

            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(10000);
            c.setReadTimeout(15000);
            c.setUseCaches(false);

            c.setRequestProperty(
                "Accept","application/json"
            );

            check(
                c.getResponseCode()==200,
                "History unavailable"
            );

            ByteArrayOutputStream out=
                new ByteArrayOutputStream();

            try(InputStream in=c.getInputStream()) {

                byte[] buffer=new byte[8192];

                int n;

                while((n=in.read(buffer))!=-1) {

                    check(
                        out.size()+n<=MAX_BYTES,
                        "Snapshot too large"
                    );

                    out.write(buffer,0,n);
                }
            }

            JSONObject root=new JSONObject(
                new String(
                    out.toByteArray(),
                    StandardCharsets.UTF_8
                )
            );

            check(
                integer(root.get("format"))==1 &&
                integer(root.get("decimals"))==8 &&
                GenesisCrypto.CHAIN_ID.equals(
                    root.get("chainId")
                ),
                "Incorrect snapshot format"
            );

            long height=integer(root.get("height"));

            JSONArray blocks=
                root.getJSONArray("blocks");

            JSONArray txs=
                root.getJSONArray("transactions");

            check(
                blocks.length()>0 &&
                blocks.length()==height+1 &&
                blocks.length()==integer(
                    root.get("blockCount")
                ),
                "Invalid block count"
            );

            check(
                txs.length()==integer(
                    root.get("transactionCount")
                ),
                "Invalid transaction count"
            );

            String tip=root.getString("tipHash");

            check(
                tip.matches("[0-9a-f]{64}") &&
                tip.equals(
                    blocks.getJSONObject(
                        blocks.length()-1
                    ).getString("hash")
                ),
                "Checkpoint mismatch"
            );

            Result result=new Result(
                height,
                root.getString("exportedAt")
            );

            for(int i=txs.length()-1;
                i>=0 && result.entries.size()<20;
                i--) {

                JSONObject tx=txs.getJSONObject(i);

                String sender=tx.getString("sender");

                String recipient=
                    tx.getString("recipient");

                if(!address.equals(sender) &&
                   !address.equals(recipient))
                    continue;

                GenesisCrypto.validateAddress(sender);
                GenesisCrypto.validateAddress(recipient);

                String id=tx.getString("id");

                check(
                    id.matches("[0-9a-f]{64}"),
                    "Invalid transaction ID"
                );

                long block=integer(
                    tx.get("blockHeight")
                );

                check(
                    block>0 && block<=height,
                    "Invalid transaction height"
                );

                JSONObject record=
                    blocks.getJSONObject((int)block);

                check(
                    integer(record.get("height"))==block,
                    "Block height mismatch"
                );

                JSONArray ids=
                    record.getJSONArray("transactions");

                boolean included=false;

                for(int j=0;j<ids.length();j++) {

                    if(id.equals(ids.get(j))) {
                        included=true;
                        break;
                    }
                }

                check(included,
                    "Transaction missing from block");

                formatGEN(tx.get("amountUnits"));
                formatGEN(tx.get("feeUnits"));

                integer(tx.get("timestamp"));

                result.entries.add(tx);
            }

            return result;

        } finally {

            c.disconnect();
        }
    }
}
