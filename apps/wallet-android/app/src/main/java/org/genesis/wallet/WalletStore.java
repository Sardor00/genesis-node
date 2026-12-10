package org.genesis.wallet;

import android.content.Context;
import android.util.AtomicFile;

import org.json.JSONObject;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.Properties;
import java.util.Arrays;
import java.util.Iterator;

public final class WalletStore {

    private static final int MAX_BYTES = 8192;

    private static final String[] FIELDS = {
        "version","chainId","address",
        "kdf","cipher","salt","iv",
        "tag","ciphertext"
    };

    private final File base;
    private final AtomicFile file;

    public WalletStore(Context context) {

        base = new File(
            context.getFilesDir(),
            "genesis-wallet-v1.json"
        );

        file = new AtomicFile(base);
    }

    public boolean exists() {
        return base.exists() ||
            new File(base.getPath()+".bak").exists() ||
            new File(base.getPath()+".new").exists();
    }

    public static byte[] readBounded(
        InputStream in
    ) throws IOException {

        ByteArrayOutputStream out =
            new ByteArrayOutputStream();

        byte[] buffer = new byte[1024];

        int count;

        while ((count=in.read(buffer)) != -1) {

            if (out.size()+count > MAX_BYTES)
                throw new IOException(
                    "Wallet file too large"
                );

            out.write(buffer,0,count);
        }

        return out.toByteArray();
    }

    public static Properties decode(byte[] data)
        throws Exception {

        if (data.length > MAX_BYTES)
            throw new IOException("Wallet too large");

        JSONObject json = new JSONObject(
            new String(
                data,StandardCharsets.UTF_8
            )
        );

        if (json.length() != FIELDS.length)
            throw new IOException(
                "Invalid wallet fields"
            );

        Object version = json.get("version");

        if (!(version instanceof Integer) ||
            ((Integer)version) != 1)
            throw new IOException(
                "Unsupported wallet version"
            );

        Properties p = new Properties();

        p.setProperty("version","1");

        for (String field:FIELDS) {

            if (field.equals("version")) continue;

            Object value = json.get(field);

            if (!(value instanceof String))
                throw new IOException(
                    "Invalid wallet field"
                );

            p.setProperty(field,(String)value);
        }

        return p;
    }

    public static byte[] encode(Properties p)
        throws Exception {

        JSONObject json = new JSONObject();

        json.put("version",1);

        for (String field:FIELDS) {

            if (field.equals("version")) continue;

            String value = p.getProperty(field);

            if (value == null)
                throw new IOException(
                    "Missing wallet field"
                );

            json.put(field,value);
        }

        byte[] data = json.toString(2)
            .getBytes(StandardCharsets.UTF_8);

        if (data.length > MAX_BYTES)
            throw new IOException(
                "Wallet too large"
            );

        return data;
    }

    public Properties load() throws Exception {

        try (InputStream in=file.openRead()) {
            return decode(readBounded(in));
        }
    }

    public void saveNew(Properties p)
        throws Exception {

        synchronized (WalletStore.class) {

            if (exists())
                throw new IOException(
                    "A wallet already exists"
                );

            byte[] data = encode(p);

            FileOutputStream out =
                file.startWrite();

            try {

                out.write(data);

                out.getFD().sync();

                file.finishWrite(out);

            } catch (Exception e) {

                file.failWrite(out);

                throw e;
            }

            Properties saved = load();

            if (!saved.equals(p))
                throw new IOException(
                    "Wallet verification failed"
                );
        }
    }
}
