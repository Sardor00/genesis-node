package org.genesis.nodepreview;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.provider.Settings;
import android.view.View;
import android.widget.*;
import java.io.InputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;

public final class MainActivity extends Activity {
    private static final String PERMISSION = "com.termux.permission.RUN_COMMAND";
    private static final int MINT = Color.rgb(115,233,186);
    private LinearLayout panel;
    private TextView status;
    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }
    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        ScrollView scroll = new ScrollView(this);
        panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setPadding(dp(24),dp(30),dp(24),dp(24));
        panel.setBackgroundColor(Color.rgb(12,17,26));
        scroll.setFillViewport(true); scroll.setFitsSystemWindows(true); scroll.addView(panel); setContentView(scroll);
        label("GENESIS / NODE",28,MINT,true);
        label("V4 TESTNET  ·  READ-ONLY",13,Color.LTGRAY,true);
        label("Android companion preview\nEngine v0.1.2-alpha",20,Color.WHITE,true);
        label("Runs the real validation engine in Termux. Each action opens a Termux session with actual output. No mining or wallet.",15,Color.LTGRAY,false);
        status=label("Setup required",15,MINT,true);
        button("Setup guide", () -> openUrl("https://github.com/Sardor00/genesis-node/tree/apps-preview/apps"));
        button("Grant Termux permission", this::grant);
        button("Install engine", () -> confirm("install.sh",null));
        button("Check engine", () -> confirm("run.sh","check"));
        button("Sync once", () -> confirm("run.sh","once"));
        button("Run continuously", () -> confirm("run.sh","continuous"));
        label("Stop a running node with Ctrl+C in Termux. The app uses a separate ledger. Do not grant command access on a device holding production keys unless you have reviewed and trust the build.",14,Color.LTGRAY,false);
    }
    private TextView label(String t,int size,int color,boolean bold) {
        TextView v=new TextView(this); v.setText(t); v.setTextSize(size); v.setTextColor(color);
        if(bold)v.setTypeface(Typeface.DEFAULT,Typeface.BOLD);
        v.setPadding(0,dp(5),0,dp(12)); panel.addView(v); return v;
    }
    private void button(String text,Runnable r) {
        Button b=new Button(this); b.setText(text); b.setAllCaps(false); b.setTextColor(Color.WHITE); b.setTextSize(16);
        GradientDrawable bg=new GradientDrawable(); bg.setColor(Color.rgb(34,49,59)); bg.setCornerRadius(dp(9)); b.setBackground(bg);
        LinearLayout.LayoutParams lp=new LinearLayout.LayoutParams(-1,dp(52)); lp.setMargins(0,0,0,dp(10)); panel.addView(b,lp);
        b.setOnClickListener(v -> r.run());
    }
    private boolean hasTermux() { try { getPackageManager().getPackageInfo("com.termux",0); return true; } catch(PackageManager.NameNotFoundException ex){return false;} }
    @Override protected void onResume() { super.onResume(); if(status!=null) status.setText(!hasTermux()?"Termux not installed":checkSelfPermission(PERMISSION)==PackageManager.PERMISSION_GRANTED?"Permission granted · inspect Termux for node status":"Termux permission required"); }
    private void grant() {
        if(!hasTermux()){openUrl("https://github.com/termux/termux-app#installation");return;}
        new AlertDialog.Builder(this).setTitle("Termux command access")
            .setMessage("This is a powerful permission: a trusted app can execute commands as your Termux user. Only grant it to a build you reviewed, preferably on a separate test device. Termux also requires allow-external-apps=true. You can revoke access in Android Settings.")
            .setNegativeButton("Cancel",null).setPositiveButton("App permissions",(d,w)->startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,Uri.parse("package:"+getPackageName())))).show();
    }
    private void confirm(String file,String mode) {
        if(!hasTermux()||checkSelfPermission(PERMISSION)!=PackageManager.PERMISSION_GRANTED){grant();return;}
        String desc = file.equals("install.sh") ? "Download the fixed public GENESIS release, install its locked dependencies and run its tests in Termux." : "Open Termux and run the selected GENESIS engine command: "+mode+". Stop continuous mode using Ctrl+C.";
        new AlertDialog.Builder(this).setTitle("Run in Termux?").setMessage(desc).setNegativeButton("Cancel",null).setPositiveButton("Run",(d,w)->execute(file,mode)).show();
    }
    private void execute(String file,String mode) {
        try(InputStream in=getAssets().open(file)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[4096]; int n;
            while ((n=in.read(buf))!=-1) out.write(buf,0,n);
            String script=new String(out.toByteArray(),StandardCharsets.UTF_8).replace("\r\n","\n");
            String[] args=mode==null?new String[]{"-c",script,"genesis-app"}:new String[]{"-c",script,"genesis-app",mode};
            Intent cmd=new Intent("com.termux.RUN_COMMAND");
            cmd.setClassName("com.termux","com.termux.app.RunCommandService");
            cmd.putExtra("com.termux.RUN_COMMAND_PATH","$PREFIX/bin/bash");
            cmd.putExtra("com.termux.RUN_COMMAND_ARGUMENTS",args);
            cmd.putExtra("com.termux.RUN_COMMAND_WORKDIR","~/");
            cmd.putExtra("com.termux.RUN_COMMAND_BACKGROUND",false);
            cmd.putExtra("com.termux.RUN_COMMAND_SESSION_ACTION","0");
            cmd.putExtra("com.termux.RUN_COMMAND_COMMAND_LABEL","GENESIS node preview");
            if(startService(cmd)==null)throw new IllegalStateException("Termux command service unavailable");
            status.setText("Command requested. Check the real output in Termux.");
        } catch(Exception e){status.setText("Cannot launch: "+e.getMessage()+". Check permission and allow-external-apps.");}
    }
    private void openUrl(String s){try{startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse(s)));}catch(Exception e){status.setText("Cannot open link: "+s);}}
}
