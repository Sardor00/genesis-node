package org.genesis.wallet;

import android.graphics.Bitmap;
import android.graphics.Color;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.common.BitMatrix;
import com.google.zxing.qrcode.QRCodeWriter;

public final class GenesisQR {

    public static Bitmap encode(String address)
        throws Exception {

        GenesisCrypto.validateAddress(address);

        BitMatrix matrix=new QRCodeWriter()
            .encode(
                address,
                BarcodeFormat.QR_CODE,
                512,512
            );

        int width=matrix.getWidth();
        int height=matrix.getHeight();

        int[] pixels=new int[width*height];

        for(int y=0;y<height;y++) {

            for(int x=0;x<width;x++) {

                pixels[y*width+x]=matrix.get(x,y)
                    ? Color.BLACK
                    : Color.WHITE;
            }
        }

        return Bitmap.createBitmap(
            pixels,width,height,
            Bitmap.Config.ARGB_8888
        );
    }
}
