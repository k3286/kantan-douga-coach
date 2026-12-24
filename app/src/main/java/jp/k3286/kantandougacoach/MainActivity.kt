package jp.k3286.kantandougacoach

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.util.Base64
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.JsResult
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.view.Gravity
import android.widget.FrameLayout
import android.widget.Toast
import androidx.core.content.FileProvider
import android.graphics.Color
import android.os.Build
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.core.view.WindowInsetsCompat
import com.google.android.gms.ads.AdRequest
import com.google.android.gms.ads.AdSize
import com.google.android.gms.ads.AdView
import com.google.android.gms.ads.MobileAds
import java.io.ByteArrayOutputStream
import org.json.JSONObject

/**
 * かんたん動画コーチ
 *
 * 単一 Activity + WebView の構成です。
 * アプリ本体（動画・コメント・記録・分析・共有）は
 * assets/app/ 以下の HTML/CSS/JS で実装し、WebView ではできないことだけを
 * ブリッジで Android 側へ委ねます：ファイル保存（SaveBridge）、
 * ファイル読み込み（BackupBridge）、共有（ShareBridge）、
 * 画面のスリープ防止と横向き全画面（ScreenBridge）、外部リンク（LinkBridge）、
 * コメントの音声入力（VoiceBridge）、背景写真の選択（BgBridge）、
 * 更新のお知らせから Play を開く処理（UpdateBridge）、
 * バナー広告の表示切り替え（AdBridge）。
 * 広告は Google AdMob のバナーを試合一覧画面と試合情報画面の下部にだけ出し、
 * 動画・コメント画面では隠します（表示可否は JS 側が通知）。
 * データは WebView の localStorage に自動保存されます。
 */
class MainActivity : Activity() {

    private lateinit var webView: WebView
    private var saveBridge: SaveBridge? = null
    private var backupBridge: BackupBridge? = null
    private var voiceBridge: VoiceBridge? = null
    private var bgBridge: BgBridge? = null
    private var adView: AdView? = null
    private var pageLoaded = false
    private var pendingShareData: String? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        webView = findViewById(R.id.webView)
        // targetSdk 35 以降はエッジツーエッジが強制され、adjustResize も
        // 効かないため、システムバーとキーボード（IME）のインセットを
        // ルートビューのパディングとして適用する。キーボード分を含めないと
        // WebView がキーボードの裏まで広がり、横向きのコメント入力ポップの
        // 投稿・マイクボタンがキーボードに隠れてしまう（v42で修正）。
        val rootView = webView.parent as? View
        if (rootView != null) {
            ViewCompat.setOnApplyWindowInsetsListener(rootView) { v, insets ->
                val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
                val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
                v.setPadding(
                    bars.left,
                    bars.top,
                    bars.right,
                    maxOf(bars.bottom, ime.bottom)
                )
                insets
            }
            ViewCompat.requestApplyInsets(rootView)
        }
        webView.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView?, url: String?) {
                pageLoaded = true
                deliverShareData()
            }
        }
        // JavaScript の confirm()/alert() を Android のダイアログで表示する。
        // これが無いと WebView では confirm() が常に false を返してしまう。
        webView.webChromeClient = object : WebChromeClient() {
            override fun onJsConfirm(view: WebView?, url: String?, message: String?, result: JsResult?): Boolean {
                AlertDialog.Builder(this@MainActivity)
                    .setMessage(message)
                    .setPositiveButton("OK") { _, _ -> result?.confirm() }
                    .setNegativeButton("キャンセル") { _, _ -> result?.cancel() }
                    .setOnCancelListener { result?.cancel() }
                    .show()
                return true
            }
            override fun onJsAlert(view: WebView?, url: String?, message: String?, result: JsResult?): Boolean {
                AlertDialog.Builder(this@MainActivity)
                    .setMessage(message)
                    .setPositiveButton("OK") { _, _ -> result?.confirm() }
                    .setOnCancelListener { result?.confirm() }
                    .show()
                return true
            }
        }
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true // localStorage による自動保存
            builtInZoomControls = true
            displayZoomControls = false
            loadWithOverviewMode = true
            useWideViewPort = true
            mediaPlaybackRequiresUserGesture = false // YouTube埋め込み再生のため
        }
        // JavaScript からファイル（JSON）を端末へ保存するためのブリッジ
        val sb = SaveBridge(this, webView)
        saveBridge = sb
        webView.addJavascriptInterface(sb, "AndroidSave")
        // JavaScript からデータファイルを読み込むためのブリッジ
        val bb = BackupBridge(this, webView)
        backupBridge = bb
        webView.addJavascriptInterface(bb, "AndroidBackup")
        // JavaScript から画面のスリープ防止を切り替えるためのブリッジ
        webView.addJavascriptInterface(ScreenBridge(this), "AndroidScreen")
        // JavaScript からファイルやテキストを他アプリへ共有するためのブリッジ
        webView.addJavascriptInterface(ShareBridge(this), "AndroidShare")
        // JavaScript から外部リンク（YouTube など）を開くためのブリッジ
        webView.addJavascriptInterface(LinkBridge(this), "AndroidLink")
        // JavaScript からコメントの音声入力を行うためのブリッジ
        val vb = VoiceBridge(this, webView)
        voiceBridge = vb
        webView.addJavascriptInterface(vb, "AndroidVoice")
        // JavaScript から更新のお知らせの「Playで更新」でストアページを開くためのブリッジ
        webView.addJavascriptInterface(UpdateBridge(this), "AndroidUpdate")
        // JavaScript から背景用の写真を選ぶためのブリッジ
        val gb = BgBridge(this, webView)
        bgBridge = gb
        webView.addJavascriptInterface(gb, "AndroidBg")

        // JavaScript からバナー広告の表示・非表示を切り替えるためのブリッジ
        webView.addJavascriptInterface(AdBridge(this), "AndroidAd")
        setupBannerAd()

        webView.loadUrl("file:///android_asset/app/index.html")
        handleShareIntent(intent)
    }

    /**
     * 画面下部に出す AdMob バナーを用意する。
     * デバッグビルドでは Google 公式のテスト広告ユニットを使い、
     * 自分の広告を誤って押す／無効なトラフィックになるのを防ぐ。
     * リリースビルドでは本番の広告ユニットを使う。
     * 広告の初期化や読み込みに失敗しても、アプリ本体はそのまま使える。
     */
    private fun setupBannerAd() {
        try {
            MobileAds.initialize(this) { }
            val container = findViewById<FrameLayout>(R.id.adContainer)
            val banner = AdView(this)
            val debuggable =
                (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
            banner.adUnitId = if (debuggable) TEST_BANNER_UNIT_ID else BANNER_UNIT_ID
            val widthDp = (resources.displayMetrics.widthPixels /
                resources.displayMetrics.density).toInt()
            banner.setAdSize(
                AdSize.getCurrentOrientationAnchoredAdaptiveBannerAdSize(this, widthDp)
            )
            container.addView(
                banner,
                FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT,
                    FrameLayout.LayoutParams.WRAP_CONTENT,
                    Gravity.CENTER
                )
            )
            adView = banner
            banner.loadAd(AdRequest.Builder().build())
        } catch (e: Exception) {
            // 広告が出なくても本体は止めない
            adView = null
        }
    }

    /** バナー枠ごと表示・非表示を切り替える（JS の AdBridge から呼ばれる） */
    fun setBannerVisible(visible: Boolean) {
        runOnUiThread {
            val container = findViewById<FrameLayout>(R.id.adContainer)
            container.visibility = if (visible) View.VISIBLE else View.GONE
            if (visible) adView?.resume() else adView?.pause()
        }
    }

    override fun onPause() {
        adView?.pause()
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        adView?.resume()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleShareIntent(intent)
    }

    /** コメント共有リンク（kantandougacoach://share?d=...）で開かれたとき、データをJSへ渡す */
    private fun handleShareIntent(intent: Intent?) {
        val data = intent?.data ?: return
        if (data.scheme != "kantandougacoach" || data.host != "share") return
        val d = data.getQueryParameter("d") ?: return
        if (d.isEmpty()) return
        pendingShareData = d
        if (pageLoaded) deliverShareData()
    }

    private fun deliverShareData() {
        val d = pendingShareData ?: return
        pendingShareData = null
        val js = "window.onShareData && window.onShareData(" + JSONObject.quote(d) + ")"
        webView.evaluateJavascript(js, null)
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == VoiceBridge.REQUEST_RECORD_AUDIO) {
            if (grantResults.isNotEmpty() &&
                grantResults[0] == PackageManager.PERMISSION_GRANTED
            ) {
                voiceBridge?.startListening()
            } else {
                voiceBridge?.notifyError(VoiceBridge.ERROR_PERMISSION_DENIED)
            }
        }
    }

    override fun onDestroy() {
        voiceBridge?.release()
        adView?.destroy()
        adView = null
        super.onDestroy()
    }

    companion object {
        // AdMob バナー広告ユニット「試合一覧バナー」
        private const val BANNER_UNIT_ID = "ca-app-pub-9693378212132122/6936969978"
        // Google 公式のテスト用バナー広告ユニット（デバッグビルドのみ）
        private const val TEST_BANNER_UNIT_ID = "ca-app-pub-3940256099942544/6300978111"
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (webView.canGoBack()) {
            webView.goBack()
        } else {
            super.onBackPressed()
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == SaveBridge.REQUEST_CREATE_DOCUMENT) {
            saveBridge?.handleCreateDocumentResult(resultCode, data)
        }
        if (requestCode == BackupBridge.REQUEST_PICK_BACKUP) {
            backupBridge?.handlePickResult(resultCode, data)
        }
        if (requestCode == BgBridge.REQUEST_PICK_BG) {
            bgBridge?.handlePickResult(resultCode, data)
        }
    }

    /**
     * JavaScript 側の window.AndroidAd.setBannerVisible(true/false) から呼ばれ、
     * バナー広告枠の表示・非表示を切り替えるブリッジ。
     * 試合一覧（ホームの試合タブ）と試合情報タブのときだけ true が来る。
     */
    class AdBridge(private val context: Context) {
        @JavascriptInterface
        fun setBannerVisible(visible: Boolean) {
            (context as? MainActivity)?.setBannerVisible(visible)
        }
    }

    /**
     * JavaScript 側の window.AndroidSave.saveFile(base64, fileName, mimeType) から呼ばれ、
     * ACTION_CREATE_DOCUMENT（SAF）でユーザーが選んだ保存先へ書き込むブリッジ。
     */
    class SaveBridge(
        private val context: Context,
        private val webView: WebView
    ) {
        companion object {
            const val REQUEST_CREATE_DOCUMENT = 1002
        }

        private var pendingBytes: ByteArray? = null
        private var pendingName: String = ""

        @JavascriptInterface
        fun saveFile(base64Data: String, fileName: String, mimeType: String) {
            val activity = context as? Activity ?: return
            val bytes = try {
                Base64.decode(base64Data, Base64.DEFAULT)
            } catch (e: IllegalArgumentException) {
                notifyResult(false, true)
                return
            }
            pendingBytes = bytes
            pendingName = fileName
            activity.runOnUiThread {
                val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = mimeType
                    putExtra(Intent.EXTRA_TITLE, fileName)
                }
                try {
                    activity.startActivityForResult(intent, REQUEST_CREATE_DOCUMENT)
                } catch (e: Exception) {
                    pendingBytes = null
                    notifyResult(false, true)
                }
            }
        }

        fun handleCreateDocumentResult(resultCode: Int, data: Intent?) {
            val bytes = pendingBytes
            pendingBytes = null
            val uri = data?.data
            if (resultCode != Activity.RESULT_OK) {
                notifyResult(false, false)
                return
            }
            if (bytes == null || uri == null) {
                notifyResult(false, true)
                return
            }
            Thread {
                var ok = false
                try {
                    context.contentResolver.openOutputStream(uri)?.use { out ->
                        out.write(bytes)
                        out.flush()
                        ok = true
                    }
                } catch (e: Exception) {
                    ok = false
                }
                notifyResult(ok, true)
            }.start()
        }

        private fun notifyResult(ok: Boolean, showToast: Boolean) {
            val activity = context as? Activity ?: return
            activity.runOnUiThread {
                if (showToast) {
                    val msg = if (ok) {
                        if (pendingName.isNotEmpty()) "保存しました：$pendingName" else "保存しました"
                    } else {
                        "保存に失敗しました"
                    }
                    Toast.makeText(context, msg, Toast.LENGTH_SHORT).show()
                }
                val js = "window.onSaveResult && window.onSaveResult(" + ok + ")"
                webView.evaluateJavascript(js, null)
            }
        }
    }

    /**
     * JavaScript 側の window.AndroidBackup.pickBackup() から呼ばれ、
     * データファイル（JSON）をドキュメントUIから選んでテキストとして読み、
     * window.onBackupFile(text) / window.onBackupError(code) で返すブリッジ。
     */
    class BackupBridge(
        private val context: Context,
        private val webView: WebView
    ) {
        companion object {
            const val REQUEST_PICK_BACKUP = 1005
            const val ERROR_CANCELLED = 1
            const val ERROR_OPEN_FAILED = 2
        }

        @JavascriptInterface
        fun pickBackup() {
            val activity = context as? Activity ?: return
            activity.runOnUiThread {
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                }
                try {
                    activity.startActivityForResult(intent, REQUEST_PICK_BACKUP)
                } catch (e: Exception) {
                    notifyError(ERROR_OPEN_FAILED)
                }
            }
        }

        fun handlePickResult(resultCode: Int, data: Intent?) {
            val uri = data?.data
            if (resultCode != Activity.RESULT_OK || uri == null) {
                notifyError(ERROR_CANCELLED)
                return
            }
            Thread {
                var text: String? = null
                try {
                    context.contentResolver.openInputStream(uri)?.use { input ->
                        val bytes = input.readBytes()
                        if (bytes.size <= 32 * 1024 * 1024) {
                            text = String(bytes, Charsets.UTF_8)
                        }
                    }
                } catch (e: Exception) {
                    text = null
                }
                val t = text
                if (t != null) notifyFile(t) else notifyError(ERROR_OPEN_FAILED)
            }.start()
        }

        private fun notifyFile(text: String) {
            val js = "window.onBackupFile && window.onBackupFile(" +
                JSONObject.quote(text) + ")"
            evalJs(context, webView, js)
        }

        private fun notifyError(code: Int) {
            val js = "window.onBackupError && window.onBackupError(" + code + ")"
            evalJs(context, webView, js)
        }
    }

    /**
     * JavaScript 側の window.AndroidScreen.setKeepScreenOn(true/false) から呼ばれ、
     * Activity の FLAG_KEEP_SCREEN_ON を切り替える（記録中のスリープ防止）。
     */
    class ScreenBridge(private val context: Context) {
        /**
         * 横向き動画タブの全画面表示。ステータスバーとナビゲーションバーを
         * 隠して映像を画面の端まで広げる（白い枠を残さない）。
         * 端からのスワイプで一時的に表示できる通常の挙動にする。
         * 縦向き・他タブへ戻ったらバーを表示し直す。
         */
        @JavascriptInterface
        fun setImmersive(on: Boolean) {
            val activity = context as? Activity ?: return
            activity.runOnUiThread {
                val window = activity.window
                // バーが一瞬見える場面でも白くならないよう黒にする
                window.statusBarColor = Color.BLACK
                window.navigationBarColor = Color.BLACK
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    window.attributes.layoutInDisplayCutoutMode =
                        if (on) WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
                        else WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_DEFAULT
                }
                val controller = WindowCompat.getInsetsController(window, window.decorView)
                controller.systemBarsBehavior =
                    WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                if (on) controller.hide(WindowInsetsCompat.Type.systemBars())
                else controller.show(WindowInsetsCompat.Type.systemBars())
            }
        }

        @JavascriptInterface
        fun setKeepScreenOn(on: Boolean) {
            val activity = context as? Activity ?: return
            activity.runOnUiThread {
                if (on) {
                    activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                } else {
                    activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                }
            }
        }
    }

    /**
     * JavaScript 側の window.AndroidShare.shareFile(base64, fileName, mimeType) /
     * shareText(text) から呼ばれ、共有シートを開くブリッジ。
     * ファイルはキャッシュ領域に置いて FileProvider 経由で渡す。
     */
    class ShareBridge(private val context: Context) {
        @JavascriptInterface
        fun shareFile(base64Data: String, fileName: String, mimeType: String) {
            val activity = context as? Activity ?: return
            val bytes = try {
                Base64.decode(base64Data, Base64.DEFAULT)
            } catch (e: IllegalArgumentException) {
                return
            }
            Thread {
                try {
                    val dir = java.io.File(context.cacheDir, "share")
                    if (!dir.exists()) dir.mkdirs()
                    val safeName = fileName.replace(Regex("[/\\\\]"), "_")
                    val file = java.io.File(dir, safeName)
                    file.writeBytes(bytes)
                    val uri = FileProvider.getUriForFile(
                        context, context.packageName + ".fileprovider", file
                    )
                    activity.runOnUiThread {
                        val intent = Intent(Intent.ACTION_SEND).apply {
                            type = mimeType
                            putExtra(Intent.EXTRA_STREAM, uri)
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }
                        try {
                            activity.startActivity(Intent.createChooser(intent, "共有"))
                        } catch (e: Exception) {
                            Toast.makeText(context, "共有できるアプリが見つかりませんでした", Toast.LENGTH_SHORT).show()
                        }
                    }
                } catch (e: Exception) {
                    activity.runOnUiThread {
                        Toast.makeText(context, "共有の準備に失敗しました", Toast.LENGTH_SHORT).show()
                    }
                }
            }.start()
        }

        @JavascriptInterface
        fun shareText(text: String) {
            val activity = context as? Activity ?: return
            activity.runOnUiThread {
                val intent = Intent(Intent.ACTION_SEND).apply {
                    type = "text/plain"
                    putExtra(Intent.EXTRA_TEXT, text)
                }
                try {
                    activity.startActivity(Intent.createChooser(intent, "共有"))
                } catch (e: Exception) {
                    Toast.makeText(context, "共有できるアプリが見つかりませんでした", Toast.LENGTH_SHORT).show()
                }
            }
        }
    }

    /**
     * JavaScript 側の window.AndroidLink.open(url) から呼ばれ、
     * YouTube など外部リンクを標準のアプリ/ブラウザで開くブリッジ。
     */
    class LinkBridge(private val context: Context) {
        @JavascriptInterface
        fun open(url: String) {
            val activity = context as? Activity ?: return
            activity.runOnUiThread {
                try {
                    activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                } catch (e: Exception) {
                    Toast.makeText(context, "リンクを開けませんでした", Toast.LENGTH_SHORT).show()
                }
            }
        }
    }

    /**
     * JavaScript 側の window.AndroidUpdate.openStorePage() から呼ばれ、
     * 更新のお知らせバナーの「Playで更新」で Play ストアのページを開くブリッジ。
     */
    class UpdateBridge(private val context: Context) {
        @JavascriptInterface
        fun openStorePage() {
            val activity = context as? Activity ?: return
            activity.runOnUiThread {
                val uri = Uri.parse(
                    "https://play.google.com/store/apps/details?id=" + activity.packageName
                )
                try {
                    activity.startActivity(Intent(Intent.ACTION_VIEW, uri))
                } catch (e: Exception) {
                    // Play ストア／ブラウザが無い環境では何もしない
                }
            }
        }
    }

    /**
     * JavaScript 側の window.AndroidBg.pickImage() から呼ばれ、写真を1枚選ばせて、
     * 背景用に縮小した JPEG を data URL として window.__bgPicked へ返します。
     * 選んだ写真は端末の外へ出ません（WebView の localStorage に保存されるだけ）。
     * スコアシートアプリの同名ブリッジと同じ仕様です。
     */
    class BgBridge(
        private val context: Context,
        private val webView: WebView
    ) {
        companion object {
            // 1001=音声権限、1002=保存、1005=バックアップと衝突しない値
            const val REQUEST_PICK_BG = 1006
        }

        @JavascriptInterface
        fun pickImage() {
            val activity = context as? Activity ?: return
            activity.runOnUiThread {
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "image/*"
                }
                try {
                    activity.startActivityForResult(intent, REQUEST_PICK_BG)
                } catch (e: Exception) {
                    // 選べなかった場合は何もしない（背景は現状のまま）
                }
            }
        }

        fun handlePickResult(resultCode: Int, data: Intent?) {
            val uri = data?.data
            if (resultCode != Activity.RESULT_OK || uri == null) return
            Thread {
                var dataUrl: String? = null
                try {
                    val bitmap = decodeImageDownscaled(context.contentResolver, uri, 1280)
                    if (bitmap != null) {
                        val baos = ByteArrayOutputStream()
                        bitmap.compress(Bitmap.CompressFormat.JPEG, 82, baos)
                        dataUrl = "data:image/jpeg;base64," +
                            Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP)
                    }
                } catch (e: Exception) {
                    dataUrl = null
                }
                val url = dataUrl
                if (url != null) {
                    evalJs(context, webView, "window.__bgPicked && window.__bgPicked(" +
                        JSONObject.quote(url) + ")")
                }
            }.start()
        }
    }

    /**
     * JavaScript 側の window.AndroidVoice.startRecognition() から呼ばれ、
     * 端末の音声認識（SpeechRecognizer）で話した言葉を文字にし、
     * window.onVoiceResult(text) / window.onVoiceError(code) で返すブリッジ。
     * コメント入力欄の音声入力に使う。マイクの許可はこのブリッジが要求する。
     */
    class VoiceBridge(
        private val context: Context,
        private val webView: WebView
    ) {
        companion object {
            const val REQUEST_RECORD_AUDIO = 1001
            const val ERROR_PERMISSION_DENIED = -1
            const val ERROR_RECOGNIZER_UNAVAILABLE = -2
        }

        private var recognizer: SpeechRecognizer? = null

        @JavascriptInterface
        fun startRecognition() {
            val activity = context as? Activity ?: return
            // SpeechRecognizer の生成・開始と権限要求はメインスレッドで行う
            activity.runOnUiThread {
                if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) ==
                    PackageManager.PERMISSION_GRANTED
                ) {
                    startListening()
                } else {
                    activity.requestPermissions(
                        arrayOf(Manifest.permission.RECORD_AUDIO),
                        REQUEST_RECORD_AUDIO
                    )
                }
            }
        }

        /** 権限が許可された状態で認識を開始する。メインスレッドで呼ぶこと。 */
        fun startListening() {
            val activity = context as? Activity ?: return
            if (!SpeechRecognizer.isRecognitionAvailable(activity)) {
                notifyError(ERROR_RECOGNIZER_UNAVAILABLE)
                return
            }
            // 認識中にもう一度呼ばれた場合は、前の認識を破棄してやり直す
            destroyRecognizer()
            val r = SpeechRecognizer.createSpeechRecognizer(activity)
            recognizer = r
            r.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {}
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {}
                override fun onPartialResults(partialResults: Bundle?) {}
                override fun onEvent(eventType: Int, params: Bundle?) {}

                override fun onError(error: Int) {
                    notifyError(error)
                }

                override fun onResults(results: Bundle?) {
                    val texts =
                        results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    val text = texts?.firstOrNull().orEmpty()
                    if (text.isNotEmpty()) {
                        notifyResult(text)
                    } else {
                        notifyError(SpeechRecognizer.ERROR_NO_MATCH)
                    }
                }
            })
            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(
                    RecognizerIntent.EXTRA_LANGUAGE_MODEL,
                    RecognizerIntent.LANGUAGE_MODEL_FREE_FORM
                )
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, "ja-JP")
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false)
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            }
            try {
                r.startListening(intent)
            } catch (e: Exception) {
                notifyError(ERROR_RECOGNIZER_UNAVAILABLE)
            }
        }

        /** Activity 破棄時に認識を止めてリソースを解放する */
        fun release() {
            destroyRecognizer()
        }

        private fun destroyRecognizer() {
            try {
                recognizer?.cancel()
                recognizer?.destroy()
            } catch (e: Exception) {
                // 破棄時の例外は無視する
            }
            recognizer = null
        }

        private fun notifyResult(text: String) {
            val js = "window.onVoiceResult && window.onVoiceResult(" +
                JSONObject.quote(text) + ")"
            evalJs(context, webView, js)
        }

        fun notifyError(code: Int) {
            val js = "window.onVoiceError && window.onVoiceError(" + code + ")"
            evalJs(context, webView, js)
        }
    }
}

/**
 * 各ブリッジから JS へ結果を返すための共通処理。
 */
private fun evalJs(context: Context, webView: WebView, js: String) {
    (context as? Activity)?.runOnUiThread {
        webView.evaluateJavascript(js, null)
    }
}

/**
 * 画像を「長い辺が maxSide 以下」になるよう、デコード時にサンプリングして
 * 読み込む共通処理（背景写真用）。フル解像度のままデコードすると大きな
 * カメラ写真で OutOfMemoryError になるため、必ずこの経路を通す。
 * EXIF の向きも反映する。失敗時は null。
 */
private fun decodeImageDownscaled(
    resolver: ContentResolver,
    uri: Uri,
    maxSide: Int
): Bitmap? {
    return try {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        var sample = 1
        val longest = maxOf(bounds.outWidth, bounds.outHeight)
        while (longest / sample > maxSide) sample *= 2
        val opts = BitmapFactory.Options().apply { inSampleSize = sample }
        val decoded = resolver.openInputStream(uri)?.use {
            BitmapFactory.decodeStream(it, null, opts)
        } ?: return null
        applyExifOrientation(resolver, uri, decoded)
    } catch (t: Throwable) {
        null
    }
}

/** EXIF の回転情報を Bitmap に反映する（回転が不要／失敗したときは元のまま） */
private fun applyExifOrientation(
    resolver: ContentResolver,
    uri: Uri,
    bitmap: Bitmap
): Bitmap {
    return try {
        var result = bitmap
        resolver.openInputStream(uri)?.use { input ->
            val exif = ExifInterface(input)
            val orientation = exif.getAttributeInt(
                ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL
            )
            val degrees = when (orientation) {
                ExifInterface.ORIENTATION_ROTATE_90 -> 90f
                ExifInterface.ORIENTATION_ROTATE_180 -> 180f
                ExifInterface.ORIENTATION_ROTATE_270 -> 270f
                else -> 0f
            }
            if (degrees != 0f) {
                val matrix = Matrix().apply { postRotate(degrees) }
                result = Bitmap.createBitmap(
                    bitmap, 0, 0, bitmap.width, bitmap.height, matrix, true
                )
            }
        }
        result
    } catch (t: Throwable) {
        bitmap
    }
}
