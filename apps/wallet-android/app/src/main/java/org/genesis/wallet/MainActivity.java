package org.genesis.wallet;

import android.app.Activity;
import android.app.AlertDialog;

import android.os.Bundle;
import android.content.*;
import android.net.Uri;

import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;

import android.text.InputType;
import android.text.Editable;

import android.view.View;
import android.view.WindowManager;

import android.widget.*;

import java.io.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.function.Consumer;

public final class MainActivity extends Activity {

    private static final int BG =
        Color.rgb(9,14,25);

    private static final int CARD =
        Color.rgb(21,33,52);

    private static final int CYAN =
        Color.rgb(96,165,250);

    private static final int MUTED =
        Color.rgb(148,163,184);

    private static final int IMPORT = 301;
    private static final int EXPORT = 302;

    private static final ExecutorService worker =
        Executors.newSingleThreadExecutor();

    private LinearLayout panel;
    private TextView status;
    private TextView balance;
    private TextView addressLabel;

    private WalletStore store;
    private GenesisPayment payments;
    private Properties wallet;

    private boolean busy = false;

    private int dp(int n) {
        return Math.round(
            n*getResources()
                .getDisplayMetrics().density
        );
    }

    @Override
    public void onCreate(Bundle saved) {

        super.onCreate(saved);

        getWindow().addFlags(
            WindowManager.LayoutParams.FLAG_SECURE
        );

        store = new WalletStore(this);
        payments = new GenesisPayment(this);

        ScrollView scroll = new ScrollView(this);

        scroll.setFillViewport(true);
        scroll.setBackgroundColor(BG);
        scroll.setVerticalScrollBarEnabled(false);

        panel = new LinearLayout(this);
        panel.setOrientation(
            LinearLayout.VERTICAL
        );

        panel.setBackgroundColor(BG);

        panel.setPadding(
            dp(22),dp(24),dp(22),dp(24)
        );

        scroll.addView(panel);

        scroll.setOnApplyWindowInsetsListener(
            (view,insets)->{

                view.setPadding(
                    insets.getSystemWindowInsetLeft(),
                    insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(),
                    insets.getSystemWindowInsetBottom()
                );

                return insets.consumeSystemWindowInsets();
            }
        );

        setContentView(scroll);

        try {

            if (store.exists())
                wallet=store.load();

            render();

        } catch(Exception e) {

            render();

            status.setText(
                "Stored wallet could not be read. " +
                "Existing files have been preserved."
            );
        }
    }

    private GradientDrawable background(
        int color,int radius
    ) {

        GradientDrawable bg =
            new GradientDrawable();

        bg.setColor(color);
        bg.setCornerRadius(dp(radius));

        return bg;
    }

    private TextView label(
        LinearLayout parent,
        String text,int size,int color,
        boolean bold
    ) {

        TextView v=new TextView(this);

        v.setText(text);
        v.setTextSize(size);
        v.setTextColor(color);

        v.setPadding(
            0,dp(5),0,dp(12)
        );

        if(bold)
            v.setTypeface(
                Typeface.DEFAULT,
                Typeface.BOLD
            );

        parent.addView(v);

        return v;
    }

    private void button(
        String title,Runnable action
    ) {

        Button b = new Button(this);

        b.setText(title);
        b.setAllCaps(false);
        b.setTextSize(15);

        b.setTypeface(
            Typeface.DEFAULT,Typeface.BOLD
        );
        b.setTextColor(Color.WHITE);

        b.setBackground(
            background(CARD,12)
        );

        LinearLayout.LayoutParams lp =
            new LinearLayout.LayoutParams(
                -1,dp(54)
            );

        lp.setMargins(0,0,0,dp(10));

        panel.addView(b,lp);

        b.setOnClickListener(v->{

            if (!busy) action.run();

        });
    }

    private void quickAction(
        LinearLayout parent,
        String title,
        Runnable action,
        boolean primary
    ) {

        Button b=new Button(this);

        b.setText(title);
        b.setAllCaps(false);
        b.setTextSize(14);
        b.setTextColor(Color.WHITE);
        b.setMinWidth(0);
        b.setMinimumWidth(0);

        b.setTypeface(
            Typeface.DEFAULT,Typeface.BOLD
        );

        b.setPadding(dp(4),0,dp(4),0);

        b.setBackground(
            background(
                primary
                    ? Color.rgb(37,99,235)
                    : Color.rgb(39,59,89),
                14
            )
        );

        LinearLayout.LayoutParams lp=
            new LinearLayout.LayoutParams(
                0,dp(52),1
            );

        lp.setMargins(dp(3),0,dp(3),0);

        parent.addView(b,lp);

        b.setOnClickListener(v->{
            if(!busy) action.run();
        });
    }

    private void render() {

        panel.removeAllViews();

        label(panel,"GENESIS",34,Color.WHITE,true);

        label(
            panel,
            "Your assets. Your keys.",
            14,MUTED,false
        );

        label(
            panel,
            "WALLET / V0.4.0 ALPHA",
            13,MUTED,true
        );

        label(
            panel,
            "GENESIS V4 TESTNET",
            12,CYAN,true
        );

        LinearLayout card =
            new LinearLayout(this);

        card.setOrientation(
            LinearLayout.VERTICAL
        );

        card.setPadding(
            dp(18),dp(18),dp(18),dp(18)
        );

        GradientDrawable balanceGradient=
            new GradientDrawable(
                GradientDrawable.Orientation.TL_BR,
                new int[]{
                    Color.rgb(30,58,106),
                    Color.rgb(15,24,43)
                }
            );

        balanceGradient.setCornerRadius(dp(24));

        balanceGradient.setStroke(
            dp(1),Color.rgb(48,76,120)
        );

        card.setBackground(balanceGradient);

        LinearLayout.LayoutParams cp =
            new LinearLayout.LayoutParams(-1,-2);

        cp.setMargins(0,0,0,dp(18));

        panel.addView(card,cp);

        label(
            card,
            "CONFIRMED BALANCE",
            12,MUTED,true
        );

        balance=label(
            card,"-- GEN",30,Color.WHITE,true
        );

        addressLabel=label(
            card,
            wallet==null ?
                "No wallet loaded" :
                wallet.getProperty("address"),
            13,Color.WHITE,false
        );

        addressLabel.setTextIsSelectable(true);

        if(wallet!=null) {

            LinearLayout actions=
                new LinearLayout(this);

            actions.setOrientation(
                LinearLayout.HORIZONTAL
            );

            actions.setPadding(
                0,dp(12),0,0
            );

            card.addView(actions);

            quickAction(
                actions,"Send",
                this::sendGEN,true
            );

            quickAction(
                actions,"Receive",
                this::receiveQR,false
            );

            quickAction(
                actions,"Copy",
                this::copyAddress,false
            );
        }

        status=label(
            panel,
            wallet==null ?
                "Create or import a wallet" :
                "Wallet loaded. Refresh balance.",
            14,MUTED,false
        );

        if(wallet==null && !store.exists()) {

            button(
                "Create encrypted wallet",
                this::create
            );

            button(
                "Import encrypted backup",
                this::importWallet
            );

        } else if(wallet!=null) {

            label(
                panel,
                "Activity & wallet tools",
                19,Color.WHITE,true
            );

            button(
                "Refresh live balance",
                this::refresh
            );



            button(
                "Inspect saved payment",
                this::inspectPayment
            );



            button(
                "Transaction history",
                this::showHistory
            );



            button(
                "Export encrypted backup",
                this::exportWallet
            );
        }

        label(
            panel,
            "Private keys are encrypted locally. " +
            "Your wallet password is required for recovery.",
            14,MUTED,false
        );

        label(
            panel,
            "Back up your encrypted wallet before receiving GEN. " +
            "If you lose the wallet and its backup, recovery may be impossible.",
            14,MUTED,false
        );

        label(
            panel,
            "Experimental payment preview. " +
            "Testnet GEN has no established monetary value.",
            13,MUTED,false
        );
    }

    private <T> void runJob(
        String message,
        Callable<T> task,
        Consumer<T> success
    ) {

        if(busy) return;

        busy=true;
        status.setText(message);

        worker.execute(()->{

            try {

                T result=task.call();

                runOnUiThread(()->{

                    if(isDestroyed()||isFinishing())
                        return;

                    busy=false;

                    success.accept(result);
                });

            } catch(Exception e) {

                runOnUiThread(()->{

                    if(isDestroyed()||isFinishing())
                        return;

                    busy=false;

                    status.setText(
                        "Operation unsuccessful. " +
                        "Check password, storage or network."
                    );
                });
            }
        });
    }

    private EditText passwordField(
        String hint
    ) {

        EditText input=new EditText(this);

        input.setHint(hint);

        input.setInputType(
            InputType.TYPE_CLASS_TEXT |
            InputType.TYPE_TEXT_VARIATION_PASSWORD
        );

        input.setSaveEnabled(false);

        input.setImportantForAutofill(
            View.IMPORTANT_FOR_AUTOFILL_NO
        );

        return input;
    }

    private char[] passwordChars(EditText input) {

        Editable text=input.getText();

        char[] result=new char[text.length()];

        text.getChars(
            0,text.length(),result,0
        );

        text.clear();

        return result;
    }

    private void askPassword(
        boolean creating,
        Consumer<char[]> action
    ) {

        LinearLayout layout =
            new LinearLayout(this);

        layout.setOrientation(
            LinearLayout.VERTICAL
        );

        layout.setPadding(
            dp(20),dp(10),dp(20),dp(10)
        );

        EditText first=passwordField(
            "Wallet password"
        );

        layout.addView(first);

        EditText confirm=passwordField(
            "Confirm password"
        );

        if(creating) layout.addView(confirm);

        AlertDialog dialog =
            new AlertDialog.Builder(this)

            .setTitle(
                creating ?
                    "Create GENESIS wallet" :
                    "Unlock encrypted backup"
            )

            .setMessage(
                creating ?
                    "Use a strong password of at least 12 characters." :
                    "Enter the original backup password."
            )

            .setView(layout)

            .setNegativeButton("Cancel",null)

            .setPositiveButton("Continue",null)

            .create();

        dialog.getWindow();

        dialog.setOnShowListener(d->{

            dialog.getWindow().addFlags(
                WindowManager.LayoutParams.FLAG_SECURE
            );

            dialog.getButton(
                AlertDialog.BUTTON_POSITIVE
            ).setOnClickListener(v->{

                char[] p=passwordChars(first);

                char[] q=passwordChars(confirm);

                boolean valid =
                    !creating ||
                    (p.length>=12 &&
                     Arrays.equals(p,q));

                Arrays.fill(q,'\0');

                if(!valid) {

                    Arrays.fill(p,'\0');

                    first.setError(
                        "Passwords must match and contain 12+ characters"
                    );

                    return;
                }

                dialog.dismiss();

                action.accept(p);
            });
        });

        dialog.setOnDismissListener(d->{

            first.getText().clear();
            confirm.getText().clear();
        });

        dialog.show();
    }

    private void create() {

        if(store.exists()) return;

        askPassword(true,password->{

            runJob(
                "Creating encrypted wallet...",

                ()->{

                    try {

                        Properties p =
                            GenesisVault.create(
                                password
                            );

                        store.saveNew(p);

                        return p;

                    } finally {

                        Arrays.fill(password,'\0');
                    }
                },

                p->{

                    wallet=p;
                    render();

                    status.setText(
                        "Wallet created. Export your backup now."
                    );
                }
            );
        });
    }

    private void sendGEN() {

        if(wallet==null) return;

        LinearLayout form=new LinearLayout(this);

        form.setOrientation(
            LinearLayout.VERTICAL
        );

        form.setPadding(
            dp(20),dp(10),dp(20),dp(10)
        );

        EditText recipient=new EditText(this);

        recipient.setHint("TGEN4 recipient address");

        recipient.setSingleLine(true);

        recipient.setSaveEnabled(false);

        form.addView(recipient);

        EditText amount=new EditText(this);

        amount.setHint("Amount in GEN");

        amount.setInputType(
            InputType.TYPE_CLASS_NUMBER |
            InputType.TYPE_NUMBER_FLAG_DECIMAL
        );

        amount.setSaveEnabled(false);

        form.addView(amount);

        new AlertDialog.Builder(this)

            .setTitle("Send testnet GEN")

            .setMessage(
                "Network fee: "+
                GenesisPayment.FEE+" GEN"
            )

            .setView(form)

            .setNegativeButton("Cancel",null)

            .setPositiveButton("Review",(d,w)->{

                String address=recipient.getText()
                    .toString().trim();

                String value=amount.getText()
                    .toString().trim();

                try {

                    GenesisCrypto.validateAddress(
                        address
                    );

                    String units=
                        GenesisCrypto.parseGEN(value);

                    if(units.equals("0"))
                        throw new IllegalArgumentException();

                } catch(Exception error) {

                    status.setText(
                        "Invalid recipient or amount"
                    );

                    return;
                }

                new AlertDialog.Builder(this)

                    .setTitle("Confirm payment")

                    .setMessage(
                        "Recipient: "+address+"\n\n"+
                        "Amount: "+value+" GEN\n"+
                        "Fee: "+GenesisPayment.FEE+
                        " GEN\n\n"+
                        "Check the full recipient address."
                    )

                    .setNegativeButton("Cancel",null)

                    .setPositiveButton(
                        "Authorize payment",
                        (dialog,which)->askPassword(
                            false,password->{

                                Properties current=wallet;

                                runJob(
                                    "Signing and saving payment...",

                                    ()->{

                                        try {

                                            return payments.prepare(
                                                current,password,
                                                address,value
                                            );

                                        } finally {

                                            Arrays.fill(
                                                password,'\0'
                                            );
                                        }
                                    },

                                    saved->{

                                        status.setText(
                                            "Signed payment saved locally"
                                        );

                                        reviewSaved(saved);
                                    }
                                );
                            }
                        )
                    ).show();

            }).show();
    }

    private void inspectPayment() {

        if(!payments.hasSavedPayment()) {

            status.setText("No locally saved payment");

            return;
        }

        runJob(
            "Reading saved payment...",
            payments::load,
            this::reviewSaved
        );
    }

    private void reviewSaved(
        GenesisPayment.Saved saved
    ) {

        if(wallet==null ||
            !saved.sender.equals(
                wallet.getProperty("address")
            )) {

            status.setText(
                "Saved payment does not match this wallet"
            );

            return;
        }

        new AlertDialog.Builder(this)

            .setTitle("Saved signed payment")

            .setMessage(
                "Recipient: "+saved.recipient+
                "\n\nAmount: "+saved.amount+
                " GEN\nFee: "+saved.fee+
                " GEN\nNonce: "+saved.nonce+
                "\n\nTransaction ID:\n"+saved.id+
                "\n\nOnly this exact signed payment "+
                "will be submitted."
            )

            .setNegativeButton("Close",null)

            .setNeutralButton(
                "Copy ID",
                (d,w)->{

                    android.content.ClipboardManager cb=
                        (android.content.ClipboardManager)
                        getSystemService(CLIPBOARD_SERVICE);

                    cb.setPrimaryClip(
                        ClipData.newPlainText(
                            "Transaction ID",saved.id
                        )
                    );
                }
            )

            .setPositiveButton(
                "Broadcast",
                (d,w)->runJob(
                    "Submitting saved payment...",
                    ()->payments.broadcast(saved),
                    result->new AlertDialog.Builder(this)
                        .setTitle("Payment result")
                        .setMessage(
                            result+"\n\nTransaction ID:\n"+
                            saved.id+
                            "\n\nCheck the explorer before "+
                            "creating another payment."
                        )
                        .setPositiveButton("OK",null)
                        .show()
                )
            ).show();
    }

    private void refresh() {

        if(wallet==null) return;

        String address =
            wallet.getProperty("address");

        balance.setText("-- GEN");

        runJob(
            "Connecting to GENESIS...",

            ()->GenesisNetwork.getAccount(
                address
            ),

            account->{

                balance.setText(
                    account.balance+" GEN"
                );

                status.setText(
                    "Account reported by GENESIS API " +
                    "| Height "+account.height
                );
            }
        );
    }

    private void receiveQR() {

        if(wallet==null) return;

        String address=wallet.getProperty("address");

        try {

            LinearLayout content=
                new LinearLayout(this);

            content.setOrientation(
                LinearLayout.VERTICAL
            );

            content.setPadding(
                dp(20),dp(12),dp(20),dp(12)
            );

            ImageView image=new ImageView(this);

            image.setImageBitmap(
                GenesisQR.encode(address)
            );

            image.setScaleType(
                ImageView.ScaleType.FIT_CENTER
            );

            content.addView(
                image,
                new LinearLayout.LayoutParams(
                    -1,dp(250)
                )
            );

            TextView text=label(
                content,address,
                13,Color.WHITE,false
            );

            text.setTextIsSelectable(true);

            label(
                content,
                "GENESIS V4 TESTNET ONLY",
                13,CYAN,true
            );

            AlertDialog dialog=
                new AlertDialog.Builder(this)
                    .setTitle("Receive GEN")
                    .setView(content)
                    .setNegativeButton("Close",null)
                    .setPositiveButton(
                        "Copy address",
                        (d,w)->copyAddress()
                    ).create();

            dialog.show();

            dialog.getWindow().addFlags(
                WindowManager.LayoutParams.FLAG_SECURE
            );

        } catch(Exception error) {

            status.setText(
                "Unable to generate receiving QR"
            );
        }
    }

    private void showHistory() {

        if(wallet==null) return;

        String address=wallet.getProperty("address");

        runJob(
            "Loading confirmed transactions...",
            ()->GenesisHistory.fetch(address),
            history->renderHistory(history,address)
        );
    }

    private void renderHistory(
        GenesisHistory.Result history,
        String address
    ) {

        ScrollView scroll=new ScrollView(this);

        LinearLayout list=new LinearLayout(this);

        list.setOrientation(
            LinearLayout.VERTICAL
        );

        list.setPadding(
            dp(20),dp(12),dp(20),dp(12)
        );

        scroll.addView(list);

        label(
            list,
            "Snapshot height: "+history.height,
            14,CYAN,true
        );

        label(
            list,
            "Exported: "+history.exportedAt+
            "\nLatest 20 confirmed transfers. "+
            "Pending payments and mining rewards "+
            "are not included.",
            12,MUTED,false
        );

        if(history.entries.isEmpty()) {

            label(
                list,
                "No confirmed transfers found.",
                16,Color.WHITE,false
            );
        }

        try {

            for(org.json.JSONObject tx:
                history.entries) {

                String sender=tx.getString("sender");

                String recipient=
                    tx.getString("recipient");

                boolean outgoing=
                    address.equals(sender);

                boolean self=
                    outgoing &&
                    address.equals(recipient);

                String direction=self
                    ? "SELF TRANSFER"
                    : outgoing ? "SENT" : "RECEIVED";

                String sign=self
                    ? "" : outgoing ? "-" : "+";

                String value=GenesisHistory.formatGEN(
                    tx.get("amountUnits")
                );

                String fee=GenesisHistory.formatGEN(
                    tx.get("feeUnits")
                );

                String id=tx.getString("id");

                long block=tx.getLong("blockHeight");

                LinearLayout card=
                    new LinearLayout(this);

                card.setOrientation(
                    LinearLayout.VERTICAL
                );

                card.setPadding(
                    dp(14),dp(14),dp(14),dp(14)
                );

                card.setBackground(
                    background(CARD,12)
                );

                LinearLayout.LayoutParams lp=
                    new LinearLayout.LayoutParams(
                        -1,-2
                    );

                lp.setMargins(
                    0,0,0,dp(12)
                );

                list.addView(card,lp);

                label(
                    card,
                    direction+"  "+sign+value+" GEN",
                    19,outgoing
                        ? Color.WHITE
                        : Color.rgb(74,222,128),
                    true
                );

                label(
                    card,
                    "Block #"+block+
                    "\nConfirmations at snapshot: "+
                    (history.height-block+1),
                    13,MUTED,false
                );

                label(
                    card,
                    (outgoing?"To: ":"From: ")+
                    (outgoing?recipient:sender),
                    12,Color.WHITE,false
                );

                label(
                    card,
                    "Transaction fee: "+fee+" GEN",
                    12,MUTED,false
                );

                TextView txId=label(
                    card,id,12,CYAN,false
                );

                txId.setTextIsSelectable(true);

                Button copy=new Button(this);

                copy.setText(
                    "Copy transaction ID"
                );

                copy.setAllCaps(false);

                copy.setOnClickListener(v->{

                    android.content.ClipboardManager cb=
                        (android.content.ClipboardManager)
                        getSystemService(CLIPBOARD_SERVICE);

                    cb.setPrimaryClip(
                        ClipData.newPlainText(
                            "GENESIS transaction ID",id
                        )
                    );
                });

                card.addView(copy);
            }

        } catch(Exception error) {

            status.setText("Invalid history records");

            return;
        }

        status.setText(
            "History loaded at height "+history.height
        );

        AlertDialog dialog=
            new AlertDialog.Builder(this)
                .setTitle("GENESIS Activity")
                .setView(scroll)
                .setPositiveButton("Close",null)
                .create();

        dialog.show();

        dialog.getWindow().addFlags(
            WindowManager.LayoutParams.FLAG_SECURE
        );
    }

    private void copyAddress() {

        if(wallet==null) return;

        android.content.ClipboardManager clipboard =
            (android.content.ClipboardManager)
            getSystemService(CLIPBOARD_SERVICE);

        clipboard.setPrimaryClip(
            ClipData.newPlainText(
                "GENESIS address",
                wallet.getProperty("address")
            )
        );

        status.setText(
            "Public receiving address copied"
        );
    }

    private void exportWallet() {

        if(wallet==null) return;

        Intent intent =
            new Intent(
                Intent.ACTION_CREATE_DOCUMENT
            );

        intent.addCategory(
            Intent.CATEGORY_OPENABLE
        );

        intent.setType("application/json");

        intent.putExtra(
            Intent.EXTRA_TITLE,
            "GENESIS-encrypted-wallet.json"
        );

        startActivityForResult(
            intent,EXPORT
        );
    }

    private void importWallet() {

        if(store.exists()) return;

        Intent intent =
            new Intent(
                Intent.ACTION_OPEN_DOCUMENT
            );

        intent.addCategory(
            Intent.CATEGORY_OPENABLE
        );

        intent.setType("application/json");

        startActivityForResult(
            intent,IMPORT
        );
    }

    @Override
    protected void onActivityResult(
        int request,int result,Intent data
    ) {

        super.onActivityResult(
            request,result,data
        );

        if(result!=RESULT_OK ||
            data==null ||
            data.getData()==null)
            return;

        Uri uri=data.getData();

        if(request==EXPORT && wallet!=null) {

            Properties current=wallet;

            runJob(
                "Exporting encrypted backup...",

                ()->{

                    byte[] encoded =
                        WalletStore.encode(current);

                    try(OutputStream out=
                        getContentResolver()
                            .openOutputStream(uri,"wt")
                    ) {

                        if(out==null)
                            throw new IOException(
                                "Backup destination unavailable"
                            );

                        out.write(encoded);
                        out.flush();
                    }

                    return true;
                },

                ok->status.setText(
                    "Encrypted backup exported. Keep it safe."
                )
            );

        } else if(request==IMPORT && !store.exists()) {

            runJob(
                "Reading encrypted backup...",

                ()->{

                    try(InputStream in=
                        getContentResolver()
                            .openInputStream(uri)
                    ) {

                        if(in==null)
                            throw new IOException(
                                "Backup unavailable"
                            );

                        return WalletStore.decode(
                            WalletStore.readBounded(in)
                        );
                    }
                },

                imported->askPassword(
                    false,password->{

                        runJob(
                            "Verifying encrypted wallet...",

                            ()->{

                                byte[] seed=null;

                                try {

                                    seed=GenesisVault.unlock(
                                        imported,password
                                    );

                                    store.saveNew(imported);

                                    return imported;

                                } finally {

                                    Arrays.fill(password,'\0');

                                    if(seed!=null)
                                        Arrays.fill(seed,(byte)0);
                                }
                            },

                            p->{

                                wallet=p;
                                render();

                                status.setText(
                                    "Encrypted wallet restored"
                                );
                            }
                        );
                    }
                )
            );
        }
    }
}
