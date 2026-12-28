package net.youtube.desktop

import android.app.Activity
import android.app.Dialog
import android.content.Intent
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Build
import android.os.Bundle
import android.text.Editable
import android.text.InputType
import android.text.TextUtils
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.SeekBar
import android.widget.TextView
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Native Vertex Settings (Phase 3 of the native shell).
 *
 * Category list + native child pages. A category that carries
 * items opens its child page in this same activity; back from
 * a child returns to the list, back from the list exits and
 * hands every accumulated change/action to the caller in one
 * payload. A category with no items keeps the old behaviour:
 * tapping it hands its id back and finishes (any changes made
 * before that ride along in the same payload).
 *
 * Contract (caller -> here), intent extras:
 *   EXTRA_CATEGORIES: JSON string
 *     [{"id":"general","title":"General","subtitle":"...",
 *       "icon":"G","items":[
 *         {"key":"hideAds","label":"Hide ads","sub":"...",
 *          "type":"toggle","value":true,"enabled":true},
 *         {"key":"startPage","label":"Start page",
 *          "type":"select","value":"DEFAULT",
 *          "options":[{"value":"DEFAULT","label":"Default"}]},
 *         {"key":"timeout","label":"Timeout","type":"slider",
 *          "value":2000,"min":500,"max":5000,"step":100,
 *          "unit":" ms"},
 *         {"key":"accent","label":"Accent","type":"color",
 *          "value":"#9be40b"},
 *         {"key":"name","label":"Name","type":"text",
 *          "value":"Vertex"},
 *         {"key":"export","label":"Export","type":"action",
 *          "action":"exportSettings"},
 *         {"label":"Section","type":"head"}]}]
 *     id + title required per category; subtitle/icon/items
 *     optional. Icon: a 1-2 char glyph is drawn as-is, anything
 *     else falls back to the title's first letter. No emoji:
 *     standing app rule, icons are glyphs or letters.
 *     Item types rendered natively: toggle, select (options as
 *     {value,label} objects or plain strings), slider/range,
 *     color (HSV dialog), text, number, action/link, head
 *     (section header), iconpicker when options are supplied.
 *     Any other type renders disabled with an honest sub line
 *     instead of pretending to work. enabled=false rows are
 *     greyed and non-interactive.
 *   EXTRA_DARK: Boolean. Absent = follow system night mode.
 *   EXTRA_TITLE: String, default "Vertex Settings".
 *   EXTRA_ACCENT: optional "#rrggbb" accent (icon glyphs,
 *     search icon, switches, sliders). Default is the APK
 *     accent #9be40b dark / #456900 light
 *     (docs/android-rvx-measured.md).
 *
 * Contract (here -> caller), companion lastResult JSON, read
 * by MainActivity on resume and pushed to
 * window.__vertexNativeSettingsPick:
 *   Exit from list with edits:
 *     {"changes":{"key":value,...},"actions":["id",...],
 *      "at":millis}
 *     changes holds only keys whose final value differs from
 *     the value handed in; actions holds every action/link id
 *     tapped, in tap order (an action's own "action" field if
 *     present, else its key). Nothing is applied here; the JS
 *     side owns applying changes and running actions, so an
 *     action tap only records and marks the row with a check.
 *   Category with no items tapped:
 *     {"categoryId":...,"title":...,"at":millis} plus
 *     "changes"/"actions" when edits were already made.
 *   Exit with no edits: lastResult stays "{}" and the result
 *     is RESULT_CANCELED, so no stale or empty pick is read.
 *   lastResult resets to "{}" on every launch.
 *   setResult mirrors the same JSON in the RESULT_JSON extra
 *   (plus RESULT_CATEGORY_ID/TITLE on the no-items path).
 *
 * Search filters categories and items: a category hit shows
 * the category row, an item hit shows the item (with its
 * category named) and tapping it opens that category with
 * the item highlighted.
 *
 * Geometry (given, RVX measured): side margin 15dp, search
 * pill 55dp high / 27dp radius, category row 56dp / radius
 * 12dp, setting card radius 16dp / min height 64dp, switch
 * 52x32dp. HSV dialog from the WebView spec in settings.js:
 * 288dp wide, radius 24, preview circle 56dp, Hue 0-360 /
 * Saturation 0-100 / Brightness 0-100, color code field,
 * Cancel/Save. Colours are the reseam Vertex Settings tokens
 * from docs/android-rvx-measured.md. Roboto = system
 * sans-serif. No new dependencies: framework views only.
 */
class NativeSettingsActivity : Activity() {

  private data class Option(val value: Any, val label: String)

  private data class Item(
    val key: String,
    val label: String,
    val sub: String,
    val type: String,
    val value: Any?,
    val options: List<Option>,
    val min: Double,
    val max: Double,
    val step: Double,
    val unit: String,
    val enabled: Boolean,
    val action: String
  )

  private data class Category(
    val id: String,
    val title: String,
    val subtitle: String,
    val icon: String,
    val items: List<Item>
  )

  private var dark = true
  private var accent = 0xFF9BE40B.toInt()
  private var categories: List<Category> = emptyList()
  private var openCategory: Category? = null
  private var highlightKey: String? = null

  // Current value per key (seeded from the payload, updated on
  // every edit so re-entering a category shows the new value),
  // the handed-in value per key, and the accumulated result.
  private val currentValues = LinkedHashMap<String, Any?>()
  private val originalValues = LinkedHashMap<String, Any?>()
  private val changes = LinkedHashMap<String, Any>()
  private val actions = mutableListOf<String>()
  private val tappedActions = mutableSetOf<String>()

  private lateinit var listBox: LinearLayout
  private lateinit var searchInput: EditText
  private lateinit var clearBtn: TextView
  private lateinit var searchPill: View
  private lateinit var titleView: TextView
  private var rootTitle = "Vertex Settings"

  // Reseam tokens (docs/android-rvx-measured.md, v4 APK-exact).
  private val surface get() = if (dark) 0xFF10150A.toInt() else 0xFFF7FCE8.toInt()
  private val container get() = if (dark) 0xFF1D2115.toInt() else 0xFFECF0DC.toInt()
  private val secondary get() = if (dark) 0xFF364D2E.toInt() else 0xFFCFEBC1.toInt()
  private val onSecondary get() = if (dark) 0xFFCFEBC1.toInt() else 0xFF2E4A12.toInt()
  private val textMain get() = if (dark) Color.WHITE else 0xFF191D13.toInt()
  private val textMuted get() = if (dark) 0xFFAAAAAA.toInt() else 0xFF5A6152.toInt()

  private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()
  private fun dpF(v: Int): Float = v * resources.displayMetrics.density

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    lastResult = "{}"

    dark = if (intent.hasExtra(EXTRA_DARK)) {
      intent.getBooleanExtra(EXTRA_DARK, true)
    } else {
      (resources.configuration.uiMode and
        Configuration.UI_MODE_NIGHT_MASK) ==
        Configuration.UI_MODE_NIGHT_YES
    }
    accent = parseColorOrNull(intent.getStringExtra(EXTRA_ACCENT))
      ?: if (dark) 0xFF9BE40B.toInt() else 0xFF456900.toInt()
    rootTitle = intent.getStringExtra(EXTRA_TITLE)
      ?.takeIf { it.isNotBlank() } ?: "Vertex Settings"
    categories = parseCategories(intent.getStringExtra(EXTRA_CATEGORIES))
    for (category in categories) {
      for (item in category.items) {
        if (item.key.isEmpty()) continue
        if (!originalValues.containsKey(item.key)) {
          originalValues[item.key] = item.value
          currentValues[item.key] = item.value
        }
      }
    }
    restoreEdits(savedInstanceState)

    window.statusBarColor = surface
    window.navigationBarColor = surface
    applyBarAppearance()

    val root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setBackgroundColor(surface)
      layoutParams = ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT)
    }
    applyInsets(root)
    root.addView(buildToolbar())
    searchPill = buildSearch()
    root.addView(searchPill)
    root.addView(buildList())
    setContentView(root)

    val restored = savedInstanceState?.getString(STATE_QUERY).orEmpty()
    if (restored.isNotEmpty()) {
      searchInput.setText(restored)
      searchInput.setSelection(restored.length)
    }
    val restoredCategory = savedInstanceState
      ?.getString(STATE_CATEGORY)
      ?.let { id -> categories.firstOrNull { it.id == id } }
    if (restoredCategory != null && restoredCategory.items.isNotEmpty()) {
      showCategory(restoredCategory, null)
    } else {
      showList()
    }
  }

  override fun onSaveInstanceState(outState: Bundle) {
    super.onSaveInstanceState(outState)
    if (::searchInput.isInitialized) {
      outState.putString(STATE_QUERY, searchInput.text.toString())
    }
    openCategory?.let { outState.putString(STATE_CATEGORY, it.id) }
    outState.putString(STATE_CHANGES, changesJson().toString())
    outState.putString(STATE_ACTIONS, JSONArray(actions).toString())
  }

  private fun restoreEdits(state: Bundle?) {
    if (state == null) return
    try {
      val saved = JSONObject(state.getString(STATE_CHANGES) ?: "{}")
      val keys = saved.keys()
      while (keys.hasNext()) {
        val key = keys.next()
        val value = jsonValue(saved.opt(key)) ?: continue
        changes[key] = value
        currentValues[key] = value
      }
      val savedActions = JSONArray(state.getString(STATE_ACTIONS) ?: "[]")
      for (i in 0 until savedActions.length()) {
        val id = savedActions.optString(i)
        if (id.isNotEmpty()) {
          actions.add(id)
          tappedActions.add(id)
        }
      }
    } catch (_: Exception) {
      // A corrupt bundle must not block the settings list.
    }
  }

  @Deprecated("Deprecated in Java")
  override fun onBackPressed() {
    handleBack()
  }

  private fun handleBack() {
    if (openCategory != null) {
      showList()
      return
    }
    if (::searchInput.isInitialized && searchInput.text.isNotEmpty()) {
      searchInput.setText("")
      return
    }
    exit()
  }

  /* ---------------- result ---------------- */

  private fun changesJson(): JSONObject {
    val out = JSONObject()
    for ((key, value) in changes) out.put(key, value)
    return out
  }

  private fun resultJson(): JSONObject {
    val out = JSONObject()
    out.put("changes", changesJson())
    out.put("actions", JSONArray(actions))
    out.put("at", System.currentTimeMillis())
    return out
  }

  private fun exit() {
    if (changes.isEmpty() && actions.isEmpty()) {
      setResult(RESULT_CANCELED)
      finish()
      return
    }
    val json = resultJson().toString()
    lastResult = json
    setResult(RESULT_OK, Intent().putExtra(RESULT_JSON, json))
    finish()
  }

  private fun pick(category: Category) {
    // No-items category: old behaviour, with any edits already
    // made riding along so they are not lost.
    val out = JSONObject()
      .put("categoryId", category.id)
      .put("title", category.title)
      .put("at", System.currentTimeMillis())
    if (changes.isNotEmpty()) out.put("changes", changesJson())
    if (actions.isNotEmpty()) out.put("actions", JSONArray(actions))
    val json = out.toString()
    lastResult = json
    setResult(RESULT_OK, Intent()
      .putExtra(RESULT_CATEGORY_ID, category.id)
      .putExtra(RESULT_CATEGORY_TITLE, category.title)
      .putExtra(RESULT_JSON, json))
    finish()
  }

  private fun recordChange(key: String, value: Any) {
    currentValues[key] = value
    if (valuesEqual(value, originalValues[key])) {
      changes.remove(key)
    } else {
      changes[key] = value
    }
  }

  private fun valuesEqual(a: Any?, b: Any?): Boolean {
    if (a is Number && b is Number) {
      return abs(a.toDouble() - b.toDouble()) < 0.0000001
    }
    return a?.toString() == b?.toString()
  }

  /* ---------------- chrome ---------------- */

  private fun applyBarAppearance() {
    if (Build.VERSION.SDK_INT >= 30) {
      val controller = window.insetsController ?: return
      val mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
        WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
      controller.setSystemBarsAppearance(if (dark) 0 else mask, mask)
    } else if (!dark) {
      @Suppress("DEPRECATION")
      window.decorView.systemUiVisibility =
        View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or
          View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
    }
  }

  private fun applyInsets(root: View) {
    if (Build.VERSION.SDK_INT < 30) {
      // Decor fits system windows by default pre-30, so the
      // content already sits below the status bar.
      return
    }
    window.setDecorFitsSystemWindows(false)
    root.setOnApplyWindowInsetsListener { view, insets ->
      val bars = insets.getInsets(
        WindowInsets.Type.systemBars() or WindowInsets.Type.ime())
      view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      insets
    }
  }

  private fun buildToolbar(): View {
    val bar = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, dp(48))
    }
    val back = TextView(this).apply {
      text = "←"
      textSize = 22f
      gravity = Gravity.CENTER
      setTextColor(textMain)
      contentDescription = "Back"
      isClickable = true
      isFocusable = true
      background = ripple(null)
      layoutParams = LinearLayout.LayoutParams(dp(48), dp(48))
      setOnClickListener { handleBack() }
    }
    titleView = TextView(this).apply {
      text = rootTitle
      textSize = 20f
      typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
      setTextColor(textMain)
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
      layoutParams = LinearLayout.LayoutParams(
        0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
    }
    bar.addView(back)
    bar.addView(titleView)
    return bar
  }

  private fun buildSearch(): View {
    val pill = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      background = rounded(container, 27)
      setPadding(dp(16), 0, dp(8), 0)
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, dp(55)).apply {
        leftMargin = dp(15)
        rightMargin = dp(15)
        topMargin = dp(4)
        bottomMargin = dp(12)
      }
    }
    val icon = ImageView(this).apply {
      setImageResource(android.R.drawable.ic_menu_search)
      setColorFilter(accent)
      contentDescription = null
      layoutParams = LinearLayout.LayoutParams(dp(22), dp(22))
    }
    searchInput = EditText(this).apply {
      hint = "Search settings"
      textSize = 16f
      typeface = Typeface.create("sans-serif", Typeface.NORMAL)
      setTextColor(textMain)
      setHintTextColor(textMuted)
      background = null
      isSingleLine = true
      inputType = InputType.TYPE_CLASS_TEXT
      imeOptions = EditorInfo.IME_ACTION_SEARCH
      setPadding(dp(12), 0, dp(4), 0)
      layoutParams = LinearLayout.LayoutParams(
        0, ViewGroup.LayoutParams.MATCH_PARENT, 1f)
      setOnEditorActionListener { _, actionId, _ ->
        if (actionId == EditorInfo.IME_ACTION_SEARCH) {
          hideKeyboard()
          true
        } else false
      }
      addTextChangedListener(object : TextWatcher {
        override fun beforeTextChanged(
          s: CharSequence?, start: Int, count: Int, after: Int
        ) {}
        override fun onTextChanged(
          s: CharSequence?, start: Int, before: Int, count: Int
        ) {}
        override fun afterTextChanged(s: Editable?) {
          val query = s?.toString().orEmpty()
          clearBtn.visibility =
            if (query.isEmpty()) View.GONE else View.VISIBLE
          if (openCategory == null) renderRows(query)
        }
      })
    }
    clearBtn = TextView(this).apply {
      text = "×"
      textSize = 20f
      gravity = Gravity.CENTER
      setTextColor(textMuted)
      contentDescription = "Clear search"
      visibility = View.GONE
      isClickable = true
      isFocusable = true
      background = ripple(rounded(Color.TRANSPARENT, 20))
      layoutParams = LinearLayout.LayoutParams(dp(40), dp(40))
      setOnClickListener { searchInput.setText("") }
    }
    pill.addView(icon)
    pill.addView(searchInput)
    pill.addView(clearBtn)
    return pill
  }

  private fun buildList(): View {
    listBox = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(15), dp(2), dp(15), dp(24))
      layoutParams = ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT)
    }
    return ScrollView(this).apply {
      isFillViewport = true
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
      addView(listBox)
    }
  }

  /* ---------------- pages ---------------- */

  private fun showList() {
    openCategory = null
    highlightKey = null
    titleView.text = rootTitle
    searchPill.visibility = View.VISIBLE
    renderRows(
      if (::searchInput.isInitialized) searchInput.text.toString()
      else "")
  }

  private fun showCategory(category: Category, highlight: String?) {
    openCategory = category
    highlightKey = highlight
    titleView.text = category.title
    searchPill.visibility = View.GONE
    hideKeyboard()
    renderItems(category)
  }

  private fun openCategoryRow(category: Category, highlight: String?) {
    if (category.items.isEmpty()) pick(category)
    else showCategory(category, highlight)
  }

  /* ---------------- category list + search ---------------- */

  private fun renderRows(query: String) {
    if (!::listBox.isInitialized) return
    val q = query.trim().lowercase()
    listBox.removeAllViews()
    if (q.isEmpty()) {
      if (categories.isEmpty()) {
        listBox.addView(emptyText("No categories"))
        return
      }
      for (category in categories) listBox.addView(buildRow(category))
      return
    }
    val categoryHits = categories.filter {
      it.title.lowercase().contains(q) ||
        it.subtitle.lowercase().contains(q) ||
        it.id.lowercase().contains(q)
    }
    val itemHits = mutableListOf<Pair<Category, Item>>()
    for (category in categories) {
      for (item in category.items) {
        if (item.type == "head") continue
        if (item.label.lowercase().contains(q) ||
          item.sub.lowercase().contains(q) ||
          item.key.lowercase().contains(q)) {
          itemHits.add(category to item)
        }
      }
    }
    if (categoryHits.isEmpty() && itemHits.isEmpty()) {
      listBox.addView(emptyText("No settings found"))
      return
    }
    for (category in categoryHits) listBox.addView(buildRow(category))
    val shownItems = itemHits.take(MAX_SEARCH_ITEMS)
    for ((category, item) in shownItems) {
      listBox.addView(buildSearchItemRow(category, item))
    }
    if (itemHits.size > shownItems.size) {
      listBox.addView(emptyText(
        (itemHits.size - shownItems.size).toString() +
          " more matching settings — keep typing to narrow down"))
    }
  }

  private fun emptyText(text: String): TextView = TextView(this).apply {
    this.text = text
    textSize = 15f
    gravity = Gravity.CENTER
    setTextColor(textMuted)
    setPadding(0, dp(32), 0, dp(32))
    layoutParams = LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.WRAP_CONTENT)
  }

  private fun buildRow(category: Category): View {
    val row = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      background = ripple(rounded(container, 12))
      setPadding(dp(14), dp(8), dp(10), dp(8))
      isClickable = true
      isFocusable = true
      contentDescription = category.title
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, dp(56)).apply {
        bottomMargin = dp(8)
      }
      setOnClickListener { openCategoryRow(category, null) }
    }

    val glyph = when {
      category.icon.length in 1..2 -> category.icon
      category.title.isNotEmpty() ->
        category.title.first().uppercaseChar().toString()
      else -> "?"
    }
    row.addView(TextView(this).apply {
      text = glyph
      textSize = 17f
      typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
      gravity = Gravity.CENTER
      setTextColor(onSecondary)
      background = rounded(secondary, 20)
      layoutParams = LinearLayout.LayoutParams(dp(40), dp(40))
    })

    val texts = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_VERTICAL
      layoutParams = LinearLayout.LayoutParams(
        0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
        leftMargin = dp(12)
      }
    }
    texts.addView(labelText(category.title))
    if (category.subtitle.isNotBlank()) {
      texts.addView(subText(category.subtitle))
    }
    row.addView(texts)
    row.addView(chevron())
    return row
  }

  private fun buildSearchItemRow(category: Category, item: Item): View {
    val row = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      background = ripple(rounded(container, 12))
      setPadding(dp(14), dp(8), dp(10), dp(8))
      isClickable = true
      isFocusable = true
      contentDescription = item.label
      minimumHeight = dp(56)
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        bottomMargin = dp(8)
      }
      setOnClickListener { openCategoryRow(category, item.key) }
    }
    val texts = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_VERTICAL
      layoutParams = LinearLayout.LayoutParams(
        0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
    }
    texts.addView(labelText(item.label))
    texts.addView(subText(category.title))
    row.addView(texts)
    row.addView(chevron())
    return row
  }

  /* ---------------- child page rows ---------------- */

  private fun renderItems(category: Category) {
    listBox.removeAllViews()
    if (category.items.isEmpty()) {
      listBox.addView(emptyText("No settings"))
      return
    }
    for (item in category.items) {
      listBox.addView(buildItemRow(category, item))
    }
  }

  private fun buildItemRow(category: Category, item: Item): View {
    if (item.type == "head" || item.type == "header" ||
      item.type == "section") {
      return TextView(this).apply {
        text = item.label
        textSize = 13f
        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        setTextColor(accent)
        setPadding(dp(2), dp(18), dp(2), dp(8))
        layoutParams = LinearLayout.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT,
          ViewGroup.LayoutParams.WRAP_CONTENT)
      }
    }

    val supported = when (item.type) {
      "toggle", "select", "slider", "range", "color", "text",
      "number", "action", "link" -> true
      "iconpicker" -> item.options.isNotEmpty()
      else -> false
    }
    val interactive = supported && item.enabled
    val highlighted = item.key.isNotEmpty() && item.key == highlightKey

    val card = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_VERTICAL
      background = rounded(
        if (highlighted) secondary else container, 16)
      setPadding(dp(16), dp(10), dp(16), dp(10))
      minimumHeight = dp(64)
      alpha = if (interactive) 1f else 0.45f
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        bottomMargin = dp(8)
      }
    }

    val top = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT)
    }
    val texts = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_VERTICAL
      layoutParams = LinearLayout.LayoutParams(
        0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
    }
    texts.addView(labelText(item.label))
    val subView = subText(itemSub(item, supported))
    if (subView.text.isNotEmpty()) texts.addView(subView)
    top.addView(texts)
    card.addView(top)

    when (item.type) {
      "toggle" -> {
        val toggle = ToggleView(this).apply {
          isOn = truthy(currentValues[item.key])
          isEnabled = interactive
          contentDescription = item.label
          layoutParams = LinearLayout.LayoutParams(dp(52), dp(32))
            .apply { leftMargin = dp(12) }
          onToggle = { on -> recordChange(item.key, on) }
        }
        top.addView(toggle)
        if (interactive) {
          card.isClickable = true
          card.setOnClickListener { toggle.flip() }
        }
      }
      "select", "iconpicker" -> {
        if (supported) {
          val shownValue = valueText(selectLabel(item))
          top.addView(shownValue)
          top.addView(chevron())
          if (interactive) {
            card.isClickable = true
            card.isFocusable = true
            card.setOnClickListener {
              showSelectDialog(item) { chosen ->
                recordChange(item.key, chosen.value)
                shownValue.text = chosen.label
              }
            }
          }
        }
      }
      "slider", "range" -> {
        card.addView(buildSliderRow(item, interactive))
      }
      "color" -> {
        val hex = colorHex(currentValues[item.key])
        val swatch = View(this).apply {
          background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(parseColorOrNull(hex) ?: Color.TRANSPARENT)
            setStroke(dp(1), textMuted)
          }
          contentDescription = hex
          layoutParams = LinearLayout.LayoutParams(dp(32), dp(32))
            .apply { leftMargin = dp(12) }
        }
        top.addView(swatch)
        if (interactive) {
          card.isClickable = true
          card.isFocusable = true
          card.setOnClickListener {
            showColorDialog(item) { chosen ->
              recordChange(item.key, chosen)
              swatch.background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(parseColorOrNull(chosen) ?: Color.TRANSPARENT)
                setStroke(dp(1), textMuted)
              }
              swatch.contentDescription = chosen
              subView.text = itemSub(item, true)
              if (subView.parent == null && subView.text.isNotEmpty()) {
                texts.addView(subView)
              }
            }
          }
        }
      }
      "text", "number" -> {
        val shown = currentValues[item.key]?.toString().orEmpty()
        val shownValue = valueText(
          if (shown.contains("\n")) "" else shown)
        if (shownValue.text.isNotEmpty()) top.addView(shownValue)
        top.addView(chevron())
        if (interactive) {
          card.isClickable = true
          card.isFocusable = true
          card.setOnClickListener {
            showTextDialog(item) { entered ->
              recordChange(item.key, entered)
              val text = entered.toString()
              shownValue.text = if (text.contains("\n")) "" else text
              if (shownValue.parent == null &&
                shownValue.text.isNotEmpty()) {
                top.addView(shownValue, top.childCount - 1)
              }
            }
          }
        }
      }
      "action", "link" -> {
        val actionId = item.action.ifEmpty { item.key }
        val mark = TextView(this).apply {
          text = if (actionId in tappedActions) "✓" else "›"
          textSize = 20f
          gravity = Gravity.CENTER
          setTextColor(if (actionId in tappedActions) accent else textMuted)
          layoutParams = LinearLayout.LayoutParams(dp(28), dp(40))
        }
        top.addView(mark)
        if (interactive) {
          card.isClickable = true
          card.isFocusable = true
          card.setOnClickListener {
            // Recorded only; JS runs it when this page exits.
            actions.add(actionId)
            tappedActions.add(actionId)
            mark.text = "✓"
            mark.setTextColor(accent)
          }
        }
      }
    }
    return card
  }

  private fun itemSub(item: Item, supported: Boolean): String {
    if (!supported) {
      return if (item.sub.isBlank()) {
        "Not available in native settings yet"
      } else {
        item.sub + "\nNot available in native settings yet"
      }
    }
    return when (item.type) {
      "color" -> {
        val hex = colorHex(currentValues[item.key]).uppercase()
        if (item.sub.isBlank()) hex else item.sub + "\n" + hex
      }
      else -> item.sub
    }
  }

  private fun buildSliderRow(item: Item, interactive: Boolean): View {
    val step = effectiveStep(item)
    val lo = min(item.min, item.max)
    val hi = max(item.min, item.max)
    val steps = max(1, ((hi - lo) / step).roundToInt())
    var value = clampStep(
      (currentValues[item.key] as? Number)?.toDouble()
        ?: item.value?.toString()?.toDoubleOrNull() ?: lo,
      lo, hi, step)

    val row = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(0, dp(6), 0, 0)
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT)
    }
    val valueView = TextView(this).apply {
      text = formatSlider(item, value)
      textSize = 14f
      typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
      gravity = Gravity.CENTER
      setTextColor(accent)
      minWidth = dp(56)
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, dp(40))
    }
    val bar = SeekBar(this).apply {
      max = steps
      progress = ((value - lo) / step).roundToInt().coerceIn(0, steps)
      isEnabled = interactive
      progressTintList = ColorStateList.valueOf(accent)
      thumbTintList = ColorStateList.valueOf(accent)
      contentDescription = item.label
      layoutParams = LinearLayout.LayoutParams(0, dp(40), 1f)
    }

    fun applyValue(next: Double, fromBar: Boolean) {
      value = clampStep(next, lo, hi, step)
      valueView.text = formatSlider(item, value)
      if (!fromBar) {
        bar.progress = ((value - lo) / step).roundToInt()
          .coerceIn(0, steps)
      }
      recordChange(item.key, sliderNumber(value, step))
    }

    bar.setOnSeekBarChangeListener(object :
      SeekBar.OnSeekBarChangeListener {
      override fun onProgressChanged(
        seekBar: SeekBar?, progress: Int, fromUser: Boolean
      ) {
        if (fromUser) applyValue(lo + progress * step, true)
      }
      override fun onStartTrackingTouch(seekBar: SeekBar?) {}
      override fun onStopTrackingTouch(seekBar: SeekBar?) {}
    })

    row.addView(stepperButton("−", interactive) {
      applyValue(value - step, false)
    })
    row.addView(bar)
    row.addView(stepperButton("+", interactive) {
      applyValue(value + step, false)
    })
    row.addView(valueView)
    return row
  }

  private fun stepperButton(
    glyph: String, interactive: Boolean, onTap: () -> Unit
  ): TextView = TextView(this).apply {
    text = glyph
    textSize = 20f
    gravity = Gravity.CENTER
    setTextColor(textMain)
    contentDescription = if (glyph == "+") "Increase" else "Decrease"
    isClickable = interactive
    isFocusable = interactive
    isEnabled = interactive
    background = ripple(rounded(secondary, 20))
    layoutParams = LinearLayout.LayoutParams(dp(40), dp(40))
    setOnClickListener { onTap() }
  }

  private fun effectiveStep(item: Item): Double {
    if (item.step > 0) return item.step
    val span = abs(item.max - item.min)
    return if (span >= 1) 1.0 else max(span / 100.0, 0.001)
  }

  private fun clampStep(
    value: Double, lo: Double, hi: Double, step: Double
  ): Double {
    val snapped = lo + ((value - lo) / step).roundToInt() * step
    return snapped.coerceIn(lo, hi)
  }

  private fun sliderNumber(value: Double, step: Double): Any {
    val rounded = Math.round(value * 1000.0) / 1000.0
    return if (step >= 1 && rounded == Math.floor(rounded) &&
      abs(rounded) <= Int.MAX_VALUE) {
      rounded.toInt()
    } else {
      rounded
    }
  }

  private fun formatSlider(item: Item, value: Double): String {
    val step = effectiveStep(item)
    val text = when {
      step >= 1 -> value.roundToInt().toString()
      step >= 0.1 -> String.format(java.util.Locale.US, "%.1f", value)
      else -> String.format(java.util.Locale.US, "%.2f", value)
    }
    return text + item.unit.trim()
  }

  private fun selectLabel(item: Item): String {
    val current = currentValues[item.key]
    val match = item.options.firstOrNull { valuesEqual(it.value, current) }
    return match?.label ?: current?.toString().orEmpty()
  }

  /* ---------------- dialogs ---------------- */

  private fun dialogShell(widthDp: Int, radiusDp: Int): Pair<Dialog, LinearLayout> {
    val dialog = Dialog(this)
    val box = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      background = rounded(surface, radiusDp)
      setPadding(dp(20), dp(18), dp(20), dp(14))
      layoutParams = ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT)
    }
    dialog.setContentView(box)
    dialog.window?.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
    val screenDp = (resources.displayMetrics.widthPixels /
      resources.displayMetrics.density).toInt()
    dialog.window?.setLayout(
      dp(min(widthDp, max(240, screenDp - 32))),
      ViewGroup.LayoutParams.WRAP_CONTENT)
    return dialog to box
  }

  private fun dialogTitle(text: String): TextView = TextView(this).apply {
    this.text = text
    textSize = 17f
    typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
    setTextColor(textMain)
    setPadding(0, 0, 0, dp(10))
    layoutParams = LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.WRAP_CONTENT)
  }

  private fun dialogButtons(
    dialog: Dialog, saveLabel: String?, onSave: (() -> Unit)?
  ): View {
    val row = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.END or Gravity.CENTER_VERTICAL
      setPadding(0, dp(10), 0, 0)
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT)
    }
    row.addView(TextView(this).apply {
      text = "Cancel"
      textSize = 15f
      gravity = Gravity.CENTER
      setTextColor(textMuted)
      isClickable = true
      isFocusable = true
      background = ripple(rounded(Color.TRANSPARENT, 20))
      setPadding(dp(16), dp(10), dp(16), dp(10))
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT,
        ViewGroup.LayoutParams.WRAP_CONTENT)
      setOnClickListener { dialog.dismiss() }
    })
    if (saveLabel != null && onSave != null) {
      row.addView(TextView(this).apply {
        text = saveLabel
        textSize = 15f
        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        gravity = Gravity.CENTER
        setTextColor(accent)
        isClickable = true
        isFocusable = true
        background = ripple(rounded(Color.TRANSPARENT, 20))
        setPadding(dp(16), dp(10), dp(16), dp(10))
        layoutParams = LinearLayout.LayoutParams(
          ViewGroup.LayoutParams.WRAP_CONTENT,
          ViewGroup.LayoutParams.WRAP_CONTENT)
        setOnClickListener {
          onSave()
          dialog.dismiss()
        }
      })
    }
    return row
  }

  private fun showSelectDialog(item: Item, onPick: (Option) -> Unit) {
    val (dialog, box) = dialogShell(320, 24)
    box.addView(dialogTitle(item.label))
    val current = currentValues[item.key]
    val optionsBox = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      layoutParams = ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT)
    }
    for (option in item.options) {
      val selected = valuesEqual(option.value, current)
      val row = LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        isClickable = true
        isFocusable = true
        background = ripple(rounded(Color.TRANSPARENT, 12))
        setPadding(dp(6), dp(10), dp(6), dp(10))
        contentDescription = option.label
        layoutParams = LinearLayout.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT,
          ViewGroup.LayoutParams.WRAP_CONTENT)
        setOnClickListener {
          onPick(option)
          dialog.dismiss()
        }
      }
      row.addView(TextView(this).apply {
        text = if (selected) "◉" else "○"
        textSize = 18f
        gravity = Gravity.CENTER
        setTextColor(if (selected) accent else textMuted)
        layoutParams = LinearLayout.LayoutParams(dp(36), dp(36))
      })
      row.addView(TextView(this).apply {
        text = option.label
        textSize = 15f
        setTextColor(textMain)
        layoutParams = LinearLayout.LayoutParams(
          0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
      })
      optionsBox.addView(row)
    }
    box.addView(ScrollView(this).apply {
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        // Cap long option lists (start page has 22) so the
        // dialog stays on screen; the list scrolls inside.
        height = dp(min(420, max(120, item.options.size * 56)))
      }
      addView(optionsBox)
    })
    box.addView(dialogButtons(dialog, null, null))
    dialog.show()
  }

  private fun showTextDialog(item: Item, onSave: (Any) -> Unit) {
    val (dialog, box) = dialogShell(320, 24)
    box.addView(dialogTitle(item.label))
    val current = currentValues[item.key]?.toString().orEmpty()
    val multiline = current.contains("\n")
    val input = EditText(this).apply {
      setText(current)
      setSelection(current.length)
      textSize = 15f
      setTextColor(textMain)
      setHintTextColor(textMuted)
      background = rounded(container, 12)
      setPadding(dp(14), dp(12), dp(14), dp(12))
      inputType = when {
        item.type == "number" ->
          InputType.TYPE_CLASS_NUMBER or
            InputType.TYPE_NUMBER_FLAG_DECIMAL or
            InputType.TYPE_NUMBER_FLAG_SIGNED
        multiline ->
          InputType.TYPE_CLASS_TEXT or
            InputType.TYPE_TEXT_FLAG_MULTI_LINE
        else -> InputType.TYPE_CLASS_TEXT
      }
      isSingleLine = !multiline
      if (multiline) {
        gravity = Gravity.TOP or Gravity.START
        minLines = 4
      }
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT)
    }
    box.addView(input)
    box.addView(dialogButtons(dialog, "Save") {
      val entered = input.text.toString()
      if (item.type == "number") {
        val parsed = entered.trim().toDoubleOrNull()
        onSave(
          if (parsed == null) entered
          else sliderNumber(parsed, 0.001))
      } else {
        onSave(entered)
      }
    })
    dialog.show()
    input.requestFocus()
  }

  private fun showColorDialog(item: Item, onSave: (String) -> Unit) {
    // HSV dialog per the WebView spec in settings.js: 288dp
    // wide, radius 24, preview circle 56, Hue/Saturation/
    // Brightness sliders, color code field, Cancel/Save.
    // No reset button: the contract carries no default value.
    val (dialog, box) = dialogShell(288, 24)
    box.addView(dialogTitle(item.label))
    if (item.sub.isNotBlank()) {
      box.addView(subText(item.sub).apply {
        setPadding(0, 0, 0, dp(10))
      })
    }
    var hsv = hexToHsv(colorHex(currentValues[item.key]))
    val preview = View(this).apply {
      layoutParams = LinearLayout.LayoutParams(dp(56), dp(56)).apply {
        gravity = Gravity.CENTER_HORIZONTAL
        bottomMargin = dp(14)
      }
    }
    box.addView(preview)
    val code = EditText(this).apply {
      textSize = 15f
      setTextColor(textMain)
      setHintTextColor(textMuted)
      hint = "#RRGGBB"
      background = rounded(container, 12)
      setPadding(dp(14), dp(10), dp(14), dp(10))
      isSingleLine = true
      inputType = InputType.TYPE_CLASS_TEXT
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        topMargin = dp(8)
      }
    }
    val bars = mutableListOf<SeekBar>()
    fun paint(fromCode: Boolean) {
      val hex = hsvToHex(hsv[0], hsv[1], hsv[2])
      preview.background = GradientDrawable().apply {
        shape = GradientDrawable.OVAL
        setColor(parseColorOrNull(hex) ?: Color.TRANSPARENT)
        setStroke(dp(1), textMuted)
      }
      if (!fromCode) {
        code.setText(hex.uppercase())
        code.setSelection(code.text.length)
      }
    }
    val specs = listOf(
      Triple("Hue", 0, 360),
      Triple("Saturation", 1, 100),
      Triple("Brightness", 2, 100))
    for ((name, index, maxValue) in specs) {
      box.addView(TextView(this).apply {
        text = name
        textSize = 13f
        setTextColor(textMuted)
        layoutParams = LinearLayout.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT,
          ViewGroup.LayoutParams.WRAP_CONTENT)
      })
      val bar = SeekBar(this).apply {
        max = maxValue
        progress = hsv[index].roundToInt().coerceIn(0, maxValue)
        progressTintList = ColorStateList.valueOf(accent)
        thumbTintList = ColorStateList.valueOf(accent)
        contentDescription = name
        layoutParams = LinearLayout.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT, dp(40))
        setOnSeekBarChangeListener(object :
          SeekBar.OnSeekBarChangeListener {
          override fun onProgressChanged(
            seekBar: SeekBar?, progress: Int, fromUser: Boolean
          ) {
            if (fromUser) {
              hsv[index] = progress.toFloat()
              paint(false)
            }
          }
          override fun onStartTrackingTouch(seekBar: SeekBar?) {}
          override fun onStopTrackingTouch(seekBar: SeekBar?) {}
        })
      }
      bars.add(bar)
      box.addView(bar)
    }
    code.addTextChangedListener(object : TextWatcher {
      override fun beforeTextChanged(
        s: CharSequence?, start: Int, count: Int, after: Int
      ) {}
      override fun onTextChanged(
        s: CharSequence?, start: Int, before: Int, count: Int
      ) {}
      override fun afterTextChanged(s: Editable?) {
        val raw = s?.toString()?.trim().orEmpty()
        if (Regex("^#?[0-9a-fA-F]{6}$").matches(raw)) {
          hsv = hexToHsv(raw)
          for ((_, index, maxValue) in specs) {
            bars[index].progress =
              hsv[index].roundToInt().coerceIn(0, maxValue)
          }
          paint(true)
        }
      }
    })
    box.addView(code)
    box.addView(dialogButtons(dialog, "Save") {
      onSave(hsvToHex(hsv[0], hsv[1], hsv[2]))
    })
    paint(false)
    dialog.show()
  }

  /* ---------------- small views ---------------- */

  private fun labelText(text: String): TextView = TextView(this).apply {
    this.text = text
    textSize = 16f
    typeface = Typeface.create("sans-serif", Typeface.NORMAL)
    setTextColor(textMain)
    maxLines = 2
    ellipsize = TextUtils.TruncateAt.END
  }

  private fun subText(text: String): TextView = TextView(this).apply {
    this.text = text
    textSize = 13f
    setTextColor(textMuted)
    maxLines = 4
    ellipsize = TextUtils.TruncateAt.END
  }

  private fun valueText(text: String): TextView = TextView(this).apply {
    this.text = text
    textSize = 14f
    gravity = Gravity.END or Gravity.CENTER_VERTICAL
    setTextColor(accent)
    maxLines = 1
    ellipsize = TextUtils.TruncateAt.END
    layoutParams = LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.WRAP_CONTENT,
      ViewGroup.LayoutParams.WRAP_CONTENT).apply {
      leftMargin = dp(12)
    }
  }

  private fun chevron(): TextView = TextView(this).apply {
    text = "›"
    textSize = 22f
    gravity = Gravity.CENTER
    setTextColor(textMuted)
    layoutParams = LinearLayout.LayoutParams(dp(28), dp(40))
  }

  /** 52x32 switch drawn to the measured size; framework
   * Switch cannot be sized exactly. */
  private inner class ToggleView(
    context: android.content.Context
  ) : View(context) {
    var isOn: Boolean = false
      set(value) {
        field = value
        invalidate()
      }
    var onToggle: ((Boolean) -> Unit)? = null
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)

    init {
      isClickable = true
      isFocusable = true
      setOnClickListener { flip() }
    }

    fun flip() {
      if (!isEnabled) return
      isOn = !isOn
      onToggle?.invoke(isOn)
    }

    override fun onDraw(canvas: Canvas) {
      super.onDraw(canvas)
      val w = width.toFloat()
      val h = height.toFloat()
      val radius = h / 2f
      paint.style = Paint.Style.FILL
      paint.color = when {
        !isEnabled -> if (dark) 0xFF2A2F22.toInt() else 0xFFD8DCCB.toInt()
        isOn -> accent
        else -> if (dark) 0xFF3A4033.toInt() else 0xFFC9CFC0.toInt()
      }
      canvas.drawRoundRect(RectF(0f, 0f, w, h), radius, radius, paint)
      val knobRadius = radius - dpF(3)
      val knobX = if (isOn) w - radius else radius
      paint.color = when {
        isOn && dark -> 0xFF10150A.toInt()
        isOn -> Color.WHITE
        else -> textMuted
      }
      canvas.drawCircle(knobX, radius, knobRadius, paint)
    }
  }

  /* ---------------- helpers ---------------- */

  private fun rounded(color: Int, radiusDp: Int): GradientDrawable =
    GradientDrawable().apply {
      shape = GradientDrawable.RECTANGLE
      cornerRadius = dpF(radiusDp)
      setColor(color)
    }

  private fun ripple(content: GradientDrawable?): RippleDrawable {
    val pressed = if (dark) 0x33FFFFFF else 0x1F000000
    return RippleDrawable(
      ColorStateList.valueOf(pressed), content, null)
  }

  private fun hideKeyboard() {
    if (!::searchInput.isInitialized) return
    val imm = getSystemService(INPUT_METHOD_SERVICE)
      as? InputMethodManager
    imm?.hideSoftInputFromWindow(searchInput.windowToken, 0)
  }

  private fun parseColorOrNull(raw: String?): Int? {
    if (raw.isNullOrBlank()) return null
    return try { Color.parseColor(raw.trim()) } catch (_: Exception) { null }
  }

  private fun truthy(value: Any?): Boolean = when (value) {
    is Boolean -> value
    is Number -> value.toDouble() != 0.0
    is String -> value.equals("true", true) || value == "1"
    else -> false
  }

  private fun colorHex(value: Any?): String {
    val raw = value?.toString()?.trim().orEmpty()
    val match = Regex("^#?([0-9a-fA-F]{6})$").find(raw)
    if (match != null) return "#" + match.groupValues[1].lowercase()
    // ARGB (#aarrggbb) keeps its RGB part; alpha is not in the
    // contract and is not edited here.
    val argb = Regex("^#?[0-9a-fA-F]{2}([0-9a-fA-F]{6})$").find(raw)
    if (argb != null) return "#" + argb.groupValues[1].lowercase()
    return "#000000"
  }

  private fun hexToHsv(hex: String): FloatArray {
    val clean = colorHex(hex).removePrefix("#")
    val n = clean.toIntOrNull(16) ?: 0
    val r = ((n shr 16) and 255) / 255f
    val g = ((n shr 8) and 255) / 255f
    val b = (n and 255) / 255f
    val mx = max(r, max(g, b))
    val mn = min(r, min(g, b))
    val d = mx - mn
    var h = 0f
    if (d != 0f) {
      h = when (mx) {
        r -> ((g - b) / d) % 6f
        g -> (b - r) / d + 2f
        else -> (r - g) / d + 4f
      }
      h *= 60f
      if (h < 0f) h += 360f
    }
    val s = if (mx == 0f) 0f else d / mx * 100f
    return floatArrayOf(h, s, mx * 100f)
  }

  private fun hsvToHex(h: Float, sIn: Float, vIn: Float): String {
    val s = sIn / 100f
    val v = vIn / 100f
    val c = v * s
    val x = c * (1f - abs((h / 60f) % 2f - 1f))
    val m = v - c
    val rgb = when {
      h < 60f -> floatArrayOf(c, x, 0f)
      h < 120f -> floatArrayOf(x, c, 0f)
      h < 180f -> floatArrayOf(0f, c, x)
      h < 240f -> floatArrayOf(0f, x, c)
      h < 300f -> floatArrayOf(x, 0f, c)
      else -> floatArrayOf(c, 0f, x)
    }
    val sb = StringBuilder("#")
    for (q in rgb) {
      sb.append(String.format(
        java.util.Locale.US, "%02x", ((q + m) * 255f).roundToInt()))
    }
    return sb.toString()
  }

  /* ---------------- parsing ---------------- */

  private fun jsonValue(raw: Any?): Any? = when (raw) {
    null, JSONObject.NULL -> null
    is Boolean, is String -> raw
    is Number -> {
      val d = raw.toDouble()
      if (d == Math.floor(d) && abs(d) <= Int.MAX_VALUE) d.toInt()
      else d
    }
    else -> raw.toString()
  }

  private fun parseItem(obj: JSONObject): Item? {
    val type = obj.optString("type").trim().lowercase()
      .ifEmpty { "action" }
    val key = obj.optString("key").trim()
    val label = obj.optString("label").trim()
      .ifEmpty { obj.optString("title").trim() }
      .ifEmpty { key }
    if (label.isEmpty()) return null
    if (key.isEmpty() && type != "head" && type != "header" &&
      type != "section") {
      // Keyless non-header rows cannot report a change or an
      // action id; skip rather than render a dead control.
      if (obj.optString("action").isBlank()) return null
    }
    val options = mutableListOf<Option>()
    val rawOptions = obj.optJSONArray("options")
    if (rawOptions != null) {
      for (i in 0 until rawOptions.length()) {
        val entry = rawOptions.opt(i)
        if (entry is JSONObject) {
          val value = jsonValue(entry.opt("value"))
            ?: entry.optString("label")
          val optionLabel = entry.optString("label")
            .ifEmpty { value.toString() }
          options.add(Option(value, optionLabel))
        } else {
          val value = jsonValue(entry) ?: continue
          options.add(Option(value, value.toString()))
        }
      }
    }
    return Item(
      key = key,
      label = label,
      sub = obj.optString("sub").trim()
        .ifEmpty { obj.optString("desc").trim() }
        .ifEmpty { obj.optString("subtitle").trim() },
      type = type,
      value = jsonValue(obj.opt("value")),
      options = options,
      min = obj.optDouble("min", 0.0),
      max = obj.optDouble("max", 100.0),
      step = obj.optDouble("step", 0.0),
      unit = obj.optString("unit"),
      enabled = if (obj.has("enabled")) {
        obj.optBoolean("enabled", true)
      } else true,
      action = obj.optString("action").trim())
  }

  private fun parseCategories(raw: String?): List<Category> {
    if (raw.isNullOrBlank()) return emptyList()
    val array = try { JSONArray(raw) } catch (_: Exception) {
      return emptyList()
    }
    val out = mutableListOf<Category>()
    for (i in 0 until array.length()) {
      val item = array.optJSONObject(i) ?: continue
      val id = item.optString("id").trim()
      val title = item.optString("title").trim().ifEmpty { id }
      if (id.isEmpty() || title.isEmpty()) continue
      val items = mutableListOf<Item>()
      val rawItems = item.optJSONArray("items")
      if (rawItems != null) {
        for (j in 0 until rawItems.length()) {
          val entry = rawItems.optJSONObject(j) ?: continue
          parseItem(entry)?.let { items.add(it) }
        }
      }
      out.add(Category(
        id = id,
        title = title,
        subtitle = item.optString("subtitle").trim(),
        icon = item.optString("icon").trim(),
        items = items))
    }
    return out
  }

  companion object {
    const val EXTRA_CATEGORIES = "categories"
    const val EXTRA_DARK = "dark"
    const val EXTRA_TITLE = "title"
    const val EXTRA_ACCENT = "accent"
    const val RESULT_CATEGORY_ID = "categoryId"
    const val RESULT_CATEGORY_TITLE = "categoryTitle"
    const val RESULT_JSON = "result"
    private const val STATE_QUERY = "query"
    private const val STATE_CATEGORY = "category"
    private const val STATE_CHANGES = "changes"
    private const val STATE_ACTIONS = "actions"
    private const val MAX_SEARCH_ITEMS = 60
    @Volatile var lastResult: String = "{}"
  }
}
