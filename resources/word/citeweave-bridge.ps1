<#
  CiteWeave 文档桥接脚本（Word / WPS 通用，仅 Windows）。

  由主进程通过 powershell.exe -NoProfile -ExecutionPolicy Bypass -File 调用：
    -Action      动作名（detect / insert-citation / insert-bibliography / read / refresh / insert-crossref）
    -PayloadPath 输入 JSON 文件路径（UTF-8）
    -ResultPath  输出 JSON 文件路径（UTF-8，无 BOM）

  约定：
  - Word 通过 Word.Application 接入，WPS 通过 KWPS.Application 接入，两者的文档对象模型兼容；
  - 引用以域（Field）形式写入，域代码形如 ADDIN CITEWEAVE_ITEM CSL_CITATION {json}，
    域结果为渲染后的引文文本，域本身携带可重算的引用数据，因此文档可长期保持可刷新；
  - 参考文献表以普通段落写入，并用书签 CiteWeave_Bibliography 标记范围，
    每条参考文献的编号用书签 CiteWeaveRef_<条目ID> 标记，正文每处引用角标用书签
    CiteWeaveCiteS_<序号>（上标）/ CiteWeaveCite_<序号>（普通）标记，均供交叉引用（REF 域）使用；
    插入引用时立即打书签，此后刷新会按最新角标文本重建。
#>

param(
  [Parameter(Mandatory = $true)][string]$Action,
  [Parameter(Mandatory = $true)][string]$PayloadPath,
  [Parameter(Mandatory = $true)][string]$ResultPath
)

$ErrorActionPreference = 'Stop'
$script:App = $null
$script:ProgId = ''

function Write-Result {
  param([hashtable]$Data)
  $Data['ok'] = $true
  $json = $Data | ConvertTo-Json -Depth 12 -Compress
  $utf8 = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($ResultPath, $json, $utf8)
}

function Write-Failure {
  param([string]$Message)
  $json = @{ ok = $false; error = $Message } | ConvertTo-Json -Depth 6 -Compress
  $utf8 = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($ResultPath, $json, $utf8)
}

function Get-UsableDocument {
  param($App)

  if ($null -eq $App) { return $null }

  try {
    $doc = $App.ActiveDocument
    if (Test-UsableDocument -Doc $doc) { return $doc }
  } catch { }

  try {
    $count = $App.Documents.Count
    for ($i = 1; $i -le $count; $i++) {
      $candidate = $App.Documents.Item($i)
      if (Test-UsableDocument -Doc $candidate) { return $candidate }
    }
  } catch { }

  return $null
}

# 联动成功后在 Word / WPS 里给出看得见的状态提示（标题栏 + 状态栏），
# 让用户知道 CiteWeave 已经接上，而不是只能靠应用侧提示猜测。
function Show-ConnectedIndicator {
  param([string]$Kind)
  if ($null -eq $script:App) { return }
  try {
    if ($Kind -eq 'word') {
      $script:App.Caption = 'Microsoft Word · CiteWeave 已连接'
    } elseif ($Kind -eq 'wps') {
      $script:App.Caption = 'WPS 文字 · CiteWeave 已连接'
    }
  } catch { }
  try {
    $script:App.StatusBar = 'CiteWeave 已连接：插入引用 / 刷新编号 / 插入交叉引用'
  } catch { }
}

# 书签名与 shared/citationBookmark.ts / wps-addin/main.js 保持一致：
# Word 书签名只允许字母、数字、下划线且最长 40 个字符，超长条目 ID 截断后追加 8 位 FNV-1a 哈希。
function Get-StableBookmarkHash {
  param([string]$Text)
  $h = [uint64]2166136261
  $bytes = [System.Text.Encoding]::UTF8.GetBytes([string]$Text)
  foreach ($b in $bytes) {
    $h = $h -bxor [uint64]$b
    $h = ($h * [uint64]16777619) -band [uint64]4294967295
  }
  return ('{0:x8}' -f [uint32]$h)
}

function Get-BibliographyBookmarkKey {
  param([string]$ItemId)
  $raw = [string]$ItemId
  $safe = $raw -replace '[^A-Za-z0-9_]', '_'
  if ($safe.Length -le 27) { return $safe }
  return $safe.Substring(0, 18) + '_' + (Get-StableBookmarkHash -Text $raw)
}

function Get-BibliographyBookmarkName {
  param([string]$ItemId)
  return 'CiteWeaveRef_' + (Get-BibliographyBookmarkKey -ItemId $ItemId)
}

# 只包住参考文献编号里的数字（如 [1] 中的 1），供「正常引用 → 自动引用」的 REF 域使用。
function Get-BibliographyNumberBookmarkName {
  param([string]$ItemId)
  return 'CiteWeaveNum_' + (Get-BibliographyBookmarkKey -ItemId $ItemId)
}

function Remove-BibliographyBookmarks {
  param($Doc)
  if ($null -eq $Doc) { return }
  try {
    for ($bi = $Doc.Bookmarks.Count; $bi -ge 1; $bi--) {
      $bm = $Doc.Bookmarks.Item($bi)
      $bmName = [string]$bm.Name
      if ($bmName -like 'CiteWeaveRef_*' -or $bmName -like 'CiteWeaveNum_*') {
        try { $bm.Delete() | Out-Null } catch { }
      }
    }
  } catch { }
}

# 给一条参考文献同时打两类书签：编号标签（[1]）与纯数字部分（1）。
function Add-BibliographyEntryBookmarks {
  param($Doc, [string]$ItemId, [string]$Label, [int]$LabelStart)
  if (-not $ItemId -or -not $Label) { return }
  try {
    $Doc.Bookmarks.Add((Get-BibliographyBookmarkName -ItemId $ItemId), $Doc.Range($LabelStart, $LabelStart + $Label.Length)) | Out-Null
  } catch { }
  $digit = [regex]::Match($Label, '\d+')
  if ($digit.Success) {
    try {
      $numStart = $LabelStart + $digit.Index
      $Doc.Bookmarks.Add((Get-BibliographyNumberBookmarkName -ItemId $ItemId), $Doc.Range($numStart, $numStart + $digit.Length)) | Out-Null
    } catch { }
  }
}

# 正文引用角标书签：上标 CiteWeaveCiteS_n，普通 CiteWeaveCite_n（n 从 1 开始，按域顺序）。
function Set-CitationBookmarks {
  param($Doc)
  if ($null -eq $Doc) { return }
  try {
    for ($bi = $Doc.Bookmarks.Count; $bi -ge 1; $bi--) {
      $bm = $Doc.Bookmarks.Item($bi)
      if ([string]$bm.Name -like 'CiteWeaveCite*') {
        try { $bm.Delete() | Out-Null } catch { }
      }
    }
  } catch { }
  $seq = 0
  for ($ci = 1; $ci -le $Doc.Fields.Count; $ci++) {
    $cf = $Doc.Fields.Item($ci)
    if ([string]$cf.Code.Text -notlike '*CITEWEAVE_ITEM*') { continue }
    $seq++
    $super = $false
    try { $super = ([int]$cf.Result.Font.Superscript) -ne 0 } catch { }
    $name = if ($super) { "CiteWeaveCiteS_$seq" } else { "CiteWeaveCite_$seq" }
    try {
      $cr = $Doc.Range([int]$cf.Result.Start, [int]$cf.Result.End)
      $Doc.Bookmarks.Add($name, $cr) | Out-Null
    } catch { }
  }
}

function Update-RefFields {
  param($Doc)
  if ($null -eq $Doc) { return }
  for ($i = 1; $i -le $Doc.Fields.Count; $i++) {
    $f = $Doc.Fields.Item($i)
    $code = ([string]$f.Code.Text).TrimStart()
    if ($code -match '^REF\s') { try { $f.Update() | Out-Null } catch { } }
  }
}

# 把文档里所有 CiteWeave 正常引用域（CITEWEAVE_ITEM）原位转成自动引用（REF 域指向 CiteWeaveNum_*）：
# 保留上标、外层括号与分隔符；连续区间折叠（如 [1-3]）用首尾两条 REF 表示。
function Convert-CitationFieldsToAutoRefs {
  param($Doc)
  $selection = $null
  try { $selection = $script:App.Selection } catch { }
  $converted = 0
  $skipped = 0
  $total = 0
  for ($fi = $Doc.Fields.Count; $fi -ge 1; $fi--) {
    $field = $Doc.Fields.Item($fi)
    $code = [string]$field.Code.Text
    if ($code -notlike '*CITEWEAVE_ITEM*') { continue }
    $total++
    $items = Get-CitationItems -Code $code
    if ($items.Count -lt 1) { $skipped++; continue }
    $text = ([string]$field.Result.Text).Trim()
    $sup = $false
    try { $sup = ([int]$field.Result.Font.Superscript) -ne 0 } catch { }

    $prefix = ''; $suffix = ''; $inner = $text
    if ($text.Length -ge 2) {
      $first = $text.Substring(0, 1); $last = $text.Substring($text.Length - 1, 1)
      $paired = ($first -eq '[' -and $last -eq ']') -or ($first -eq '(' -and $last -eq ')') -or ($first -eq '（' -and $last -eq '）') -or ($first -eq '［' -and $last -eq '］')
      if ($paired) { $prefix = $first; $suffix = $last; $inner = $text.Substring(1, $text.Length - 2) }
    }
    $delim = ','
    if ($inner -match '、') { $delim = '、' }
    elseif ($inner -match ';') { $delim = ';' }
    elseif ($inner -match ',') { $delim = ',' }
    else {
      $dm = [regex]::Match($inner, '[–—\-~]')
      if ($dm.Success) { $delim = $dm.Value }
    }
    $selected = @($items)
    if ($delim -match '[–—\-~]' -and $items.Count -gt 2) {
      $selected = @($items[0], $items[$items.Count - 1])
    }
    $bookmarks = @()
    $ok = $true
    foreach ($it in $selected) {
      $bm = Get-BibliographyNumberBookmarkName -ItemId ([string]$it.id)
      if (-not $Doc.Bookmarks.Exists($bm)) { $ok = $false; break }
      $bookmarks += $bm
    }
    if (-not $ok) { $skipped++; continue }

    # WPS / Word 的域起始标记位于 Code.Start 前一位；从那里删到域末尾才不会吞掉后一个字符。
    $start = [int]$field.Code.Start - 1
    $end = [int]$field.Result.End
    try { $field.Locked = $false } catch { }
    try { $Doc.Range($start, $end + 1).Delete() | Out-Null } catch { $skipped++; continue }
    $pos = $start
    if ($prefix) {
      $pr = $Doc.Range($pos, $pos)
      try { $pr.InsertBefore($prefix) | Out-Null } catch { }
      if ($sup) { try { $Doc.Range($pos, $pos + $prefix.Length).Font.Superscript = $true } catch { } }
      $pos = $pos + $prefix.Length
    }
    $created = 0
    for ($bi = 0; $bi -lt $bookmarks.Count; $bi++) {
      if ($bi -gt 0) {
        try { $Doc.Range($pos, $pos).InsertAfter($delim) | Out-Null } catch { }
        if ($sup) { try { $Doc.Range($pos, $pos + $delim.Length).Font.Superscript = $true } catch { } }
        $pos = $pos + $delim.Length
      }
      try {
        if ($null -ne $selection) {
          $selection.SetRange($pos, $pos)
          $refField = $Doc.Fields.Add($selection.Range, 35, '"x"', $false)
        } else {
          $refField = $Doc.Fields.Add($Doc.Range($pos, $pos), 35, '"x"', $false)
        }
        try { $refField.Update() | Out-Null } catch { }
        try { $refField.Locked = $false } catch { }
        $refField.Code.Text = " REF $($bookmarks[$bi]) \h "
        try { $refField.Update() | Out-Null } catch { }
        try { $refField.Result.Font.Superscript = [bool]$sup } catch { }
        $pos = [int]$refField.Result.End + 1
        $created++
      } catch { break }
    }
    if ($created -lt $bookmarks.Count) { $skipped++; continue }
    if ($suffix) {
      try { $Doc.Range($pos, $pos).InsertAfter($suffix) | Out-Null } catch { }
      if ($sup) { try { $Doc.Range($pos, $pos + $suffix.Length).Font.Superscript = $true } catch { } }
    }
    $converted++
  }
  # 正文引用域已转成 REF 域，旧的 CiteWeaveCite* 书签不再对应引用角标，清理掉。
  try {
    for ($bi = $Doc.Bookmarks.Count; $bi -ge 1; $bi--) {
      $bm = $Doc.Bookmarks.Item($bi)
      if ([string]$bm.Name -like 'CiteWeaveCite*') { try { $bm.Delete() | Out-Null } catch { } }
    }
  } catch { }
  return @{ converted = $converted; skipped = $skipped; total = $total }
}

function Get-OfficeApp {
  param([switch]$CreateIfMissing)
  $candidates = @(
    @{ Id = 'Word.Application'; Kind = 'word' },
    @{ Id = 'KWPS.Application'; Kind = 'wps' }
  )

  $fallbackApp = $null
  $fallbackKind = 'none'

  foreach ($candidate in $candidates) {
    $app = $null
    try {
      $app = [Runtime.InteropServices.Marshal]::GetActiveObject($candidate.Id)
    } catch {
      $app = $null
    }
    if ($null -eq $app) { continue }

    if ($null -eq $fallbackApp) {
      $fallbackApp = $app
      $fallbackKind = $candidate.Kind
      $script:App = $app
      $script:ProgId = $candidate.Id
    }

    # 有真正文档的那个实例优先：Word 与 WPS 同时安装时，
    # Word.Application 可能被 WPS 的兼容层占用，必须挑用户正在编辑的那一个。
    if ($null -ne (Get-UsableDocument -App $app)) {
      $script:App = $app
      $script:ProgId = $candidate.Id
      Show-ConnectedIndicator -Kind $candidate.Kind
      return $candidate.Kind
    }
  }

  # 没有任何实例里有可用文档：保留第一个连上的实例，
  # 让上层给出「请先打开文档」的提示，而不是「未安装」。
  if ($null -ne $fallbackApp) {
    Show-ConnectedIndicator -Kind $fallbackKind
    return $fallbackKind
  }

  # 不主动启动办公软件：用户没打开文档时，写入应当明确报错，
  # 而不是悄悄新建一个空白文档把引用写进去。
  return 'none'
}

# 判断一个文档对象是否真的可用。
  # WPS 的文档 Name 常常是空的，不能用名字来判断；用 Content 是否可用更可靠。
  function Test-UsableDocument {
    param($Doc)
    if ($null -eq $Doc) { return $false }
    try {
      $content = $Doc.Content
      if ($null -eq $content) { return $false }
      return $true
    } catch {
      return $false
    }
  }

function Get-TargetDocument {
  param([switch]$CreateIfMissing)

  if ($null -eq $script:App) { return $null }

  $doc = Get-UsableDocument -App $script:App
  if ($null -ne $doc) { return $doc }

  if ($CreateIfMissing) {
    try {
      $created = $script:App.Documents.Add()
      if (Test-UsableDocument -Doc $created) { return $created }
    } catch {
      return $null
    }
  }

  return $null
}

function Get-InsertionRange {
  param($Doc)

  # 优先使用光标位置；Word / WPS 在没有活动窗口时 Selection 会是 null，
  # 这时退回文档末尾，避免直接失败。
  $selection = $null
  try { $selection = $script:App.Selection } catch { }
  if ($null -ne $selection) {
    try {
      $range = $selection.Range
      if ($null -ne $range) { return $range }
    } catch { }
  }

  $range = $Doc.Content
  $range.Collapse(0)
  return $range
}

function Get-DocumentEndPosition {
  param($Doc)
  $range = $Doc.Content
  return [int]$range.End
}

function Get-DocumentState {
  param($Doc)

  $state = @{
    app = $script:AppKind
    ready = $false
    documentName = ''
    documentPath = ''
    saved = $true
    citationCount = 0
    hasBibliography = $false
    message = ''
  }

  if ($null -eq $Doc) {
    $state['message'] = '未找到打开的文档。'
    return $state
  }

  try { $state['documentName'] = [string]$Doc.Name } catch { }
  try { $state['documentPath'] = [string]$Doc.FullName } catch { }
  try { $state['saved'] = [bool]$Doc.Saved } catch { }
  try {
    $count = 0
    for ($i = 1; $i -le $Doc.Fields.Count; $i++) {
      $code = [string]$Doc.Fields.Item($i).Code.Text
      if ($code -like '*CITEWEAVE_ITEM*') { $count++ }
    }
    $state['citationCount'] = $count
  } catch { }
  try { $state['hasBibliography'] = [bool]$Doc.Bookmarks.Exists('CiteWeave_Bibliography') } catch { }
  $state['ready'] = $true

  return $state
}

function Get-CitationFields {
  param($Doc)

  $result = @()
  for ($i = 1; $i -le $Doc.Fields.Count; $i++) {
    $field = $Doc.Fields.Item($i)
    $code = [string]$field.Code.Text
    if ($code -notlike '*CITEWEAVE_ITEM*') { continue }

    $json = ''
    $start = $code.IndexOf('{')
    $end = $code.LastIndexOf('}')
    if ($start -ge 0 -and $end -gt $start) {
      $json = $code.Substring($start, $end - $start + 1)
    }

    $items = @()
    if ($json) {
      try {
        $parsed = $json | ConvertFrom-Json
        if ($parsed -and $parsed.items) { $items = @($parsed.items) }
      } catch {
        $items = @()
      }
    }

    $superscript = $false
    try { $superscript = ([int]$field.Result.Font.Superscript) -ne 0 } catch { }

    $result += @{
      index = $result.Count
      items = $items
      text = [string]$field.Result.Text
      superscript = $superscript
    }
  }

  return $result
}

function Get-BibliographyLines {
  param($Doc)

  $lines = @()
  if (-not $Doc.Bookmarks.Exists('CiteWeave_Bibliography')) { return $lines }

  $range = $Doc.Bookmarks.Item('CiteWeave_Bibliography').Range
  $text = [string]$range.Text
  foreach ($line in ($text -split "`r")) {
    $trimmed = $line.Trim()
    if ($trimmed) { $lines += $trimmed }
  }

  return $lines
}

function Get-Payload {
  if (-not (Test-Path $PayloadPath)) { throw "payload 不存在：$PayloadPath" }
  $raw = [System.IO.File]::ReadAllText($PayloadPath, [System.Text.Encoding]::UTF8)
  if (-not $raw.Trim()) { return @{} }
  return ($raw | ConvertFrom-Json)
}

# 从引用域代码（ADDIN CITEWEAVE_ITEM CSL_CITATION {json}）里取出 JSON 文本。
function Get-CodeJsonText {
  param([string]$Code)
  $text = [string]$Code
  $start = $text.IndexOf('{')
  $end = $text.LastIndexOf('}')
  if ($start -lt 0 -or $end -le $start) { return '' }
  return $text.Substring($start, $end - $start + 1)
}

# 取出引用域里的 CSL-JSON 条目数组。
function Get-CitationItems {
  param([string]$Code)
  $items = @()
  $json = Get-CodeJsonText -Code $Code
  if (-not $json) { return ,$items }
  try {
    $parsed = $json | ConvertFrom-Json
    if ($parsed -and $null -ne $parsed.items) { $items = @($parsed.items) }
  } catch { }
  return ,$items
}

# 把新条目的 items 并入上一个引用域：去重后仍为多个条目时返回合并后的 JSON。
# 若新条目已在旧域里（MergedCount>0 但返回空串），调用方只需移动光标、不重复插入。
function Join-CitationJson {
  param([object[]]$OldItems, [object[]]$NewItems, [ref]$MergedCount)
  $merged = New-Object System.Collections.ArrayList
  $seen = @{}
  foreach ($it in @($OldItems)) {
    $id = [string]$it.id
    if (-not $seen.ContainsKey($id)) { $seen[$id] = $true; [void]$merged.Add($it) }
  }
  $added = 0
  foreach ($it in @($NewItems)) {
    $id = [string]$it.id
    if (-not $seen.ContainsKey($id)) { $seen[$id] = $true; [void]$merged.Add($it); $added++ }
  }
  $MergedCount.Value = $merged.Count
  if ($added -eq 0 -or $merged.Count -lt 2) { return '' }
  $payload = [ordered]@{
    items = @($merged.ToArray())
    properties = @{ noteIndex = 0 }
  }
  return ($payload | ConvertTo-Json -Depth 12 -Compress)
}

try {
  $payload = Get-Payload
  # 只附着到用户已经打开的 Word / WPS，绝不擅自新建实例：
  # 否则引用会被写进一个用户看不见的空白文档。
  $kind = Get-OfficeApp
  $script:AppKind = $kind

  switch ($Action) {
    'detect' {
      $doc = Get-TargetDocument
      $state = Get-DocumentState -Doc $doc
      Write-Result @{ state = $state }
      break
    }

    'insert-citation' {
      $doc = Get-TargetDocument -CreateIfMissing
      if ($null -eq $doc) { throw '没有可写入的文档，请先在 Word / WPS 中打开文档。' }

      $code = [string]$payload.code
      $text = [string]$payload.text
      $superscript = [bool]$payload.superscript

      $selection = $null
      try { $selection = $script:App.Selection } catch { }
      $range = Get-InsertionRange -Doc $doc

      # 上标合并：插入点紧邻上一个上标引用域时，把新条目并入该域（随后刷新按合并方式重排）。
      $mergeSuperscript = [bool]$payload.mergeSuperscript
      $merged = $false
      if ($superscript -and $mergeSuperscript -and $null -ne $range) {
        $pos = [int]$range.Start
        $target = $null
        for ($fi = 1; $fi -le $doc.Fields.Count; $fi++) {
          $candidate = $doc.Fields.Item($fi)
          $candidateCode = [string]$candidate.Code.Text
          if ($candidateCode -notlike '*CITEWEAVE_ITEM*') { continue }
          $candidateSuper = $false
          try { $candidateSuper = ([int]$candidate.Result.Font.Superscript) -ne 0 } catch { }
          if (-not $candidateSuper) { continue }
          $candidateEnd = -1
          try { $candidateEnd = [int]$candidate.Result.End + 1 } catch { }
          if ($candidateEnd -ge 0 -and [Math]::Abs($pos - $candidateEnd) -le 1) { $target = $candidate }
        }
        if ($null -ne $target) {
          $mergedCount = 0
          $mergedJson = Join-CitationJson -OldItems (Get-CitationItems -Code ([string]$target.Code.Text)) -NewItems (Get-CitationItems -Code $code) -MergedCount ([ref]$mergedCount)
          if ($mergedCount -gt 0) {
            if ($mergedJson) {
              try {
                try { $target.Locked = $false } catch { }
                $target.Code.Text = " ADDIN CITEWEAVE_ITEM CSL_CITATION $mergedJson "
                try { $target.Locked = $true } catch { }
                $merged = $true
              } catch {
                $merged = $false
              }
            } else {
              # 新条目已在该引用域里：不重复插入，只把光标移到该域之后。
              $merged = $true
            }
          }
          if ($merged) {
            try {
              $afterEnd = [int]$target.Result.End + 1
              if ($null -ne $selection) { $selection.SetRange($afterEnd, $afterEnd) }
            } catch { }
          }
        }
      }

      if (-not $merged) {
        # 先建一个 Word 能求值的 QUOTE 域拿到「代码 + 分隔符 + 结果」的完整结构，
        # 再替换成 ADDIN 引用域代码并写入渲染结果：
        # 直接 Fields.Add(-1, ADDIN 代码) 得到的空域没有分隔符，写结果会落到域外，
        # 而全局 Fields.Update() 又会把 ADDIN 自定义域重新求值成空白。
        $field = $doc.Fields.Add($range, 35, '"x"', $false)
        try { $field.Update() | Out-Null } catch { }
        $field.Code.Text = " $code "
        $res = $field.Result
        $res.Text = $text
        $res.Font.Superscript = [bool]$superscript
        try { $field.Locked = $true } catch { }

        $end = $field.Result.End + 1
        try {
          if ($null -ne $selection) { $selection.SetRange($end, $end) }
        } catch { }
      }

      # 插入后立即给正文角标打书签，后续交叉引用无需等待刷新即可选到。
      Set-CitationBookmarks -Doc $doc

      $state = Get-DocumentState -Doc $doc
      Write-Result @{ state = $state }
      break
    }

    'insert-bibliography' {
      $doc = Get-TargetDocument -CreateIfMissing
      if ($null -eq $doc) { throw '没有可写入的文档，请先在 Word / WPS 中打开文档。' }

      $heading = [string]$payload.heading
      $entries = @($payload.entries)

      # 已有参考文献表时先整体替换，保证刷新不会重复堆叠。
      if ($doc.Bookmarks.Exists('CiteWeave_Bibliography')) {
        $old = $doc.Bookmarks.Item('CiteWeave_Bibliography').Range
        $old.Delete() | Out-Null
      }
      Remove-BibliographyBookmarks -Doc $doc

      # 用文档 Range 定位插入点，不依赖光标（Word / WPS 没有活动光标时也可用）。
      $cursorPos = Get-DocumentEndPosition -Doc $doc
      $doc.Range($cursorPos, $cursorPos).InsertAfter("`r")
      $cursorPos = $cursorPos + 1

      $blockStart = $cursorPos
      if ($heading) {
        $doc.Range($cursorPos, $cursorPos).InsertAfter($heading + "`r")
        $cursorPos = $cursorPos + $heading.Length + 1
      }

      foreach ($entry in $entries) {
        $label = [string]$entry.label
        $text = [string]$entry.text
        $itemId = [string]$entry.itemId
        $labelStart = $cursorPos
        if ($label) {
          $doc.Range($cursorPos, $cursorPos).InsertAfter($label + ' ')
          $cursorPos = $cursorPos + $label.Length + 1
          $labelEnd = $cursorPos - 1
          if ($itemId) {
            Add-BibliographyEntryBookmarks -Doc $doc -ItemId $itemId -Label $label -LabelStart $labelStart
          }
        }
        $doc.Range($cursorPos, $cursorPos).InsertAfter($text + "`r")
        $cursorPos = $cursorPos + $text.Length + 1
      }

      $blockEnd = $cursorPos
      try {
        # 参考文献左对齐：避免继承正文的两端对齐，遇到 DOI 等长串时把上一行词间空格拉宽
        $doc.Range($blockStart, $blockEnd).ParagraphFormat.Alignment = 0
      } catch { }
      try {
        $doc.Bookmarks.Add('CiteWeave_Bibliography', $doc.Range($blockStart, $blockEnd)) | Out-Null
      } catch { }

      $state = Get-DocumentState -Doc $doc
      Write-Result @{ state = $state }
      break
    }

    'read' {
      $doc = Get-TargetDocument
      $state = Get-DocumentState -Doc $doc
      $citations = @()
      $bibliography = @()
      if ($null -ne $doc) {
        $citations = Get-CitationFields -Doc $doc
        $bibliography = Get-BibliographyLines -Doc $doc
      }
      Write-Result @{ state = $state; citations = $citations; bibliography = $bibliography }
      break
    }

    'refresh' {
      $doc = Get-TargetDocument
      if ($null -eq $doc) { throw '没有可刷新的文档，请先在 Word / WPS 中打开文档。' }

      $results = @($payload.results)
      $index = 0
      for ($i = 1; $i -le $doc.Fields.Count; $i++) {
        $field = $doc.Fields.Item($i)
        $code = [string]$field.Code.Text
        if ($code -notlike '*CITEWEAVE_ITEM*') { continue }
        if ($index -ge $results.Count) { break }

        $entry = $results[$index]
        $text = [string]$entry.text
        $superscript = [bool]$entry.superscript
        try { $field.Locked = $false } catch { }
        $res = $field.Result
        $res.Text = $text
        $res.Font.Superscript = [bool]$superscript
        try { $field.Locked = $true } catch { }
        $index++
      }
      $updated = $index

      # 参考文献表整体重建。
      $entries = @($payload.bibliography)
      if ($entries.Count -gt 0) {
        if ($doc.Bookmarks.Exists('CiteWeave_Bibliography')) {
          $old = $doc.Bookmarks.Item('CiteWeave_Bibliography').Range
          $old.Delete() | Out-Null
        }
        Remove-BibliographyBookmarks -Doc $doc
        $selection = $null
        try { $selection = $script:App.Selection } catch { }
        if ($null -ne $selection) {
          $selection.EndKey(6) | Out-Null
          $selection.TypeParagraph()
          $blockStart = $selection.Start
          $heading = [string]$payload.heading
          if ($heading) {
            $selection.TypeText($heading)
            $selection.TypeParagraph()
          }
          foreach ($entry in $entries) {
            $label = [string]$entry.label
            $text = [string]$entry.text
            $itemId = [string]$entry.itemId
            $labelStart = $selection.Start
            if ($label) {
              $selection.TypeText($label + ' ')
              $labelEnd = $labelStart + $label.Length
              if ($itemId) {
                Add-BibliographyEntryBookmarks -Doc $doc -ItemId $itemId -Label $label -LabelStart $labelStart
              }
            }
            $selection.TypeText($text)
            $selection.TypeParagraph()
          }
          $blockEnd = $selection.End
        } else {
          # 没有活动光标时，用文档 Range 重建同样的内容。
          $cursorPos = Get-DocumentEndPosition -Doc $doc
          $doc.Range($cursorPos, $cursorPos).InsertAfter("`r")
          $cursorPos = $cursorPos + 1
          $blockStart = $cursorPos
          $heading = [string]$payload.heading
          if ($heading) {
            $doc.Range($cursorPos, $cursorPos).InsertAfter($heading + "`r")
            $cursorPos = $cursorPos + $heading.Length + 1
          }
          foreach ($entry in $entries) {
            $label = [string]$entry.label
            $text = [string]$entry.text
            $itemId = [string]$entry.itemId
            $labelStart = $cursorPos
            if ($label) {
              $doc.Range($cursorPos, $cursorPos).InsertAfter($label + ' ')
              $cursorPos = $cursorPos + $label.Length + 1
              $labelEnd = $cursorPos - 1
              if ($itemId) {
                Add-BibliographyEntryBookmarks -Doc $doc -ItemId $itemId -Label $label -LabelStart $labelStart
              }
            }
            $doc.Range($cursorPos, $cursorPos).InsertAfter($text + "`r")
            $cursorPos = $cursorPos + $text.Length + 1
          }
          $blockEnd = $cursorPos
        }
        try {
          # 参考文献左对齐：避免继承正文的两端对齐，遇到 DOI 等长串时把上一行词间空格拉宽
          $doc.Range($blockStart, $blockEnd).ParagraphFormat.Alignment = 0
        } catch { }
        try {
          $doc.Bookmarks.Add('CiteWeave_Bibliography', $doc.Range($blockStart, $blockEnd)) | Out-Null
        } catch { }
      }

      # 正文引用域加书签：上标引用为 CiteWeaveCiteS_n，普通引用为 CiteWeaveCite_n。
      Set-CitationBookmarks -Doc $doc

      # 只刷新交叉引用（REF）域；CiteWeave 引用域的结果是样式渲染好的文本，
      # 不能被 Word 重新求值（ADDIN 域会被清空成空白）。
      for ($i = 1; $i -le $doc.Fields.Count; $i++) {
        $f = $doc.Fields.Item($i)
        $fcode = [string]$f.Code.Text
        if ($fcode -match '^\s*REF\s') {
          try { $f.Update() | Out-Null } catch { }
        }
      }

      $state = Get-DocumentState -Doc $doc
      $citations = Get-CitationFields -Doc $doc
      $bibliography = Get-BibliographyLines -Doc $doc
      Write-Result @{ state = $state; citations = $citations; bibliography = $bibliography; updated = $updated }
      break
    }

    'insert-crossref' {
      $doc = Get-TargetDocument -CreateIfMissing
      if ($null -eq $doc) { throw '没有可写入的文档，请先在 Word / WPS 中打开文档。' }

      $bookmark = [string]$payload.bookmark
      $text = [string]$payload.text
      $superscript = [bool]$payload.superscript
      if (-not $bookmark) { throw '缺少交叉引用目标书签。' }
      if (-not $doc.Bookmarks.Exists($bookmark)) {
        throw "文档中没有名为 $bookmark 的书签，请先插入引用（正文角标书签会随插入自动生成）。"
      }

      $selection = $null
      try { $selection = $script:App.Selection } catch { }
      $range = Get-InsertionRange -Doc $doc
      $field = $doc.Fields.Add($range, -1, "REF $bookmark \h", $false)
      try { $field.Update() | Out-Null } catch { }
      $res = $field.Result
      # REF 域正常会按书签内容自动显示；只有求值为空时才用传入文本兜底，避免破坏域结构。
      if ($text -and -not ([string]$res.Text).Trim()) {
        try { $res.Text = $text } catch { }
      }
      if ($superscript -or ($bookmark -like 'CiteWeaveCiteS_*')) {
        try { $field.Result.Font.Superscript = $true } catch { }
      }
      $end = $field.Result.End + 1
      try {
        if ($null -ne $selection) { $selection.SetRange($end, $end) }
      } catch { }

      $state = Get-DocumentState -Doc $doc
      Write-Result @{ state = $state }
      break
    }

    'convert-citations' {
      $doc = Get-TargetDocument
      if ($null -eq $doc) { throw '没有可转换的文档，请先在 Word / WPS 中打开文档。' }
      $outcome = Convert-CitationFieldsToAutoRefs -Doc $doc
      $state = Get-DocumentState -Doc $doc
      $citations = Get-CitationFields -Doc $doc
      Write-Result @{
        state = $state
        citations = $citations
        converted = $outcome.converted
        skipped = $outcome.skipped
        total = $outcome.total
      }
      break
    }

    default {
      throw "未知动作：$Action"
    }
  }
} catch {
  Write-Failure -Message $_.Exception.Message
  exit 1
}
