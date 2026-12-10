package org.genesis.wallet;

import android.content.Context;
import android.util.AtomicFile;

import org.json.JSONObject;

import java.io.*;
import java.net.URL;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Properties;

import javax.net.ssl.HttpsURLConnection;

public final class GenesisPayment {

    public static final String FEE="0.00001";

    private final AtomicFile outbox;
    private final File base;

    public GenesisPayment(Context context) {

        base=new File(
            context.getFilesDir(),
            "outgoing-payment.json"
        );

        outbox=new AtomicFile(base);
    }

    private static void check(
        boolean condition,String message
    ) throws IOException {

        if(!condition)
            throw new IOException(message);
    }

    public boolean hasSavedPayment() {

        return base.exists() ||
            new File(base.getPath()+".bak").exists() ||
            new File(base.getPath()+".new").exists();
    }

    public static final class Saved {

        public final String transaction;
        public final String id;
        public final String sender;
        public final String recipient;
        public final String amount;
        public final String fee;
        public final long nonce;

        Saved(String transaction,String id)
            throws Exception {

            this.transaction=transaction;
            this.id=id;

            check(
                transaction.getBytes(
                    StandardCharsets.UTF_8
                ).length<=4096,
                "Transaction too large"
            );

            check(
                GenesisCrypto.transactionId(
                    transaction
                ).equals(id),
                "Saved transaction checksum mismatch"
            );

            JSONObject tx=new JSONObject(
                transaction
            );

            check(
                GenesisCrypto.CHAIN_ID.equals(
                    tx.get("chainId")
                ),
                "Incorrect payment network"
            );

            sender=tx.getString("sender");
            recipient=tx.getString("recipient");

            GenesisCrypto.validateAddress(sender);
            GenesisCrypto.validateAddress(recipient);

            amount=new java.math.BigDecimal(
                new BigInteger(
                    tx.getString("amountUnits")
                ),8
            ).toPlainString();

            fee=new java.math.BigDecimal(
                new BigInteger(
                    tx.getString("feeUnits")
                ),8
            ).toPlainString();

            nonce=tx.getLong("nonce");

            check(
                nonce>0 &&
                nonce<=9007199254740991L,
                "Invalid saved nonce"
            );
        }
    }

    public Saved load() throws Exception {

        try(InputStream in=outbox.openRead()) {

            JSONObject json=new JSONObject(
                new String(
                    WalletStore.readBounded(in),
                    StandardCharsets.UTF_8
                )
            );

            return new Saved(
                json.getString("transaction"),
                json.getString("id")
            );
        }
    }

    private void save(Saved payment)
        throws Exception {

        JSONObject json=new JSONObject();

        json.put(
            "transaction",payment.transaction
        );

        json.put("id",payment.id);

        byte[] bytes=json.toString().getBytes(
            StandardCharsets.UTF_8
        );

        FileOutputStream stream=
            outbox.startWrite();

        try {

            stream.write(bytes);

            stream.getFD().sync();

            outbox.finishWrite(stream);

        } catch(Exception error) {

            outbox.failWrite(stream);

            throw error;
        }

        Saved stored=load();

        check(
            stored.id.equals(payment.id) &&
            stored.transaction.equals(
                payment.transaction
            ),
            "Payment persistence failed"
        );
    }

    public synchronized Saved prepare(
        Properties vault,
        char[] password,
        String recipient,
        String amount
    ) throws Exception {

        GenesisCrypto.validateAddress(recipient);

        String sender=vault.getProperty("address");

        String amountUnits=
            GenesisCrypto.parseGEN(amount);

        String feeUnits=
            GenesisCrypto.parseGEN(FEE);

        BigInteger value=new BigInteger(
            amountUnits
        );

        check(
            value.signum()>0,
            "Amount must be positive"
        );

        GenesisNetwork.Account account=
            GenesisNetwork.getAccount(sender);

        if(hasSavedPayment()) {

            Saved previous=load();

            check(
                previous.sender.equals(sender),
                "Saved payment sender mismatch"
            );

            check(
                account.confirmedNonce>=previous.nonce,
                "Previous payment remains unresolved"
            );
        }

        check(
            account.pendingCount==0 &&
            account.nextNonce!=null,
            "Outgoing payment already pending"
        );

        BigInteger total=value.add(
            new BigInteger(feeUnits)
        );

        check(
            total.compareTo(
                new BigInteger(account.balanceUnits)
            )<=0,
            "Insufficient confirmed balance"
        );

        byte[] seed=null;

        try {

            seed=GenesisVault.unlock(
                vault,password
            );

            check(
                sender.equals(
                    GenesisCrypto.address(
                        GenesisCrypto.publicKeyHex(seed)
                    )
                ),
                "Wallet identity mismatch"
            );

            String transaction=
                GenesisCrypto.signTransaction(
                    seed,
                    recipient,
                    amountUnits,
                    feeUnits,
                    account.nextNonce,
                    System.currentTimeMillis()
                );

            Saved payment=new Saved(
                transaction,
                GenesisCrypto.transactionId(
                    transaction
                )
            );

            save(payment);

            return payment;

        } finally {

            if(seed!=null)
                Arrays.fill(seed,(byte)0);
        }
    }

    public String broadcast(Saved payment) {

        HttpsURLConnection connection=null;

        try {

            Saved stored=load();

            if(!stored.id.equals(payment.id))
                return "UNKNOWN: Saved payment changed";

            GenesisNetwork.Account account=
                GenesisNetwork.getAccount(
                    payment.sender
                );

            if(account.confirmedNonce>=payment.nonce)
                return "NONCE CONSUMED: Check explorer for confirmation";

            if(account.pendingCount>0)
                return "OUTGOING PENDING: Check explorer";

            if(account.nextNonce==null ||
                account.nextNonce!=payment.nonce)
                return "UNKNOWN: Nonce unavailable";

            URL url=new URL(
                GenesisNetwork.ORIGIN+
                "/v1/transactions"
            );

            connection=(HttpsURLConnection)
                url.openConnection();

            connection.setRequestMethod("POST");
            connection.setDoOutput(true);
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(10000);
            connection.setReadTimeout(10000);

            connection.setRequestProperty(
                "Content-Type","application/json"
            );

            connection.setRequestProperty(
                "X-Genesis-Wallet","1"
            );

            byte[] body=payment.transaction.getBytes(
                StandardCharsets.UTF_8
            );

            connection.setFixedLengthStreamingMode(
                body.length
            );

            try(OutputStream out=
                connection.getOutputStream()) {

                out.write(body);
            }

            int code=connection.getResponseCode();

            InputStream raw=code>=400
                ? connection.getErrorStream()
                : connection.getInputStream();

            if(raw==null)
                return "UNKNOWN: No response";

            ByteArrayOutputStream response=
                new ByteArrayOutputStream();

            try(InputStream in=raw) {

                byte[] buffer=new byte[1024];
                int n;

                while((n=in.read(buffer))!=-1) {

                    check(
                        response.size()+n<=16384,
                        "Response too large"
                    );

                    response.write(buffer,0,n);
                }
            }

            JSONObject result=new JSONObject(
                new String(
                    response.toByteArray(),
                    StandardCharsets.UTF_8
                )
            );

            if(!payment.id.equals(
                result.optString("txId")
            ))
                return "UNKNOWN: Response ID mismatch";

            if(code==202 &&
                Boolean.TRUE.equals(
                    result.opt("accepted")
                ) &&
                "PENDING".equals(
                    result.optString("status")
                ))
                return "PENDING: Accepted by GENESIS";

            String reason=result.optString(
                "reason",""
            );

            if(code==409 &&
                Boolean.FALSE.equals(
                    result.opt("accepted")
                ) &&
                reason.matches("[A-Z0-9_]{1,80}"))
                return "REJECTED: "+reason;

            return "UNKNOWN: Check saved payment";

        } catch(Exception error) {

            return "UNKNOWN: Check saved payment before retrying";

        } finally {

            if(connection!=null)
                connection.disconnect();
        }
    }
}
