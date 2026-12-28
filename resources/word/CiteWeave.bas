Attribute VB_Name = "CiteWeave"
Option Explicit

'==============================================================================
' CiteWeave connector for Microsoft Word and WPS Writer (Windows).
'
' Import: open the VBA editor (Alt+F11), choose File > Import File..., and pick
' CiteWeave.bas. Then run any macro below from Developer > Macros (or assign
' the macros to a ribbon button / Quick Access Toolbar).
'
' The macros talk to the running CiteWeave desktop app through its local
' connector service on 127.0.0.1. The port and the access token are read
' from %APPDATA%\CiteWeave\connector.json, which the app writes on startup.
'
' All document edits are performed by Word/WPS itself, so no automation of the
' office application is needed from the app side while a macro is running.
'==============================================================================

Private Const CONFIG_NAME As String = "connector.json"
Private Const BOOKMARK_PREFIX As String = "CiteWeaveRef_"
Private Const BIB_BOOKMARK As String = "CiteWeave_Bibliography"

#If VBA7 Then
    Private Declare PtrSafe Sub Sleep Lib "kernel32" (ByVal dwMilliseconds As Long)
#Else
    Private Declare Sub Sleep Lib "kernel32" (ByVal dwMilliseconds As Long)
#End If

'------------------------------------------------------------------------------
' Configuration
'------------------------------------------------------------------------------

Private Function CiteWeave_ConfigFolder() As String
    CiteWeave_ConfigFolder = Environ$("APPDATA") & "\CiteWeave"
End Function

Private Function CiteWeave_ConfigPath() As String
    CiteWeave_ConfigPath = CiteWeave_ConfigFolder() & "\" & CONFIG_NAME
End Function

Private Function CiteWeave_ReadConfig() As String
    Dim fileNo As Integer, content As String
    If Dir$(CiteWeave_ConfigPath()) = "" Then Exit Function
    fileNo = FreeFile
    Open CiteWeave_ConfigPath() For Input As #fileNo
    content = Input$(LOF(fileNo), fileNo)
    Close #fileNo
    CiteWeave_ReadConfig = content
End Function

Private Function CiteWeave_JsonString(ByVal config As String, ByVal key As String) As String
    Dim marker As String, startAt As Long, endAt As Long
    marker = """" & key & """"
    startAt = InStr(config, marker)
    If startAt = 0 Then Exit Function
    startAt = InStr(startAt + Len(marker), config, ":")
    If startAt = 0 Then Exit Function
    startAt = InStr(startAt, config, """")
    If startAt = 0 Then Exit Function
    endAt = InStr(startAt + 1, config, """")
    If endAt = 0 Then Exit Function
    CiteWeave_JsonString = Mid$(config, startAt + 1, endAt - startAt - 1)
End Function

Private Function CiteWeave_Port() As Long
    Dim config As String, marker As String, startAt As Long, endAt As Long, raw As String
    config = CiteWeave_ReadConfig()
    If Len(config) = 0 Then Exit Function
    marker = """port"""
    startAt = InStr(config, marker)
    If startAt = 0 Then Exit Function
    startAt = InStr(startAt, config, ":")
    If startAt = 0 Then Exit Function
    endAt = startAt
    Do While Mid$(config, endAt, 1) <> "," And Mid$(config, endAt, 1) <> "}" And endAt < Len(config)
        endAt = endAt + 1
    Loop
    raw = Trim$(Mid$(config, startAt, endAt - startAt))
    If Len(raw) > 0 Then CiteWeave_Port = CLng(raw)
End Function

Private Function CiteWeave_Token() As String
    CiteWeave_Token = CiteWeave_JsonString(CiteWeave_ReadConfig(), "token")
End Function

'------------------------------------------------------------------------------
' HTTP helper
'------------------------------------------------------------------------------

Private Function CiteWeave_Utf8Bytes(ByVal text As String) As Byte()
    Dim stream As Object
    Set stream = CreateObject("ADODB.Stream")
    stream.Type = 1
    stream.Charset = "utf-8"
    stream.Open
    stream.WriteText text
    stream.Position = 0
    stream.Type = 2
    CiteWeave_Utf8Bytes = stream.Read
    stream.Close
End Function

Private Function CiteWeave_Http(ByVal method As String, ByVal path As String, ByVal body As String) As String
    Dim http As Object, url As String, port As Long
    port = CiteWeave_Port()
    If port = 0 Then
        CiteWeave_Http = "STATUS=ERR" & vbLf & "MSG=CiteWeave is not running."
        Exit Function
    End If
    url = "http://127.0.0.1:" & CStr(port) & path
    On Error GoTo Failed
    Set http = CreateObject("WinHttp.WinHttpRequest.5.1")
    http.responseCharset = "utf-8"
    http.Open method, url, False
    http.setRequestHeader "X-CiteWeave-Token", CiteWeave_Token()
    If UCase$(method) = "POST" Then
        http.setRequestHeader "Content-Type", "text/plain; charset=utf-8"
        http.Send CiteWeave_Utf8Bytes(body)
    Else
        http.Send
    End If
    CiteWeave_Http = http.responseText
    Exit Function
Failed:
    CiteWeave_Http = "STATUS=ERR" & vbLf & "MSG=" & Err.Description
End Function

'------------------------------------------------------------------------------
' Line protocol helpers
'------------------------------------------------------------------------------

Private Function CiteWeave_LineValue(ByVal payload As String, ByVal key As String) As String
    Dim parts() As String, i As Long, prefix As String
    prefix = key & "="
    parts = Split(payload, vbLf)
    For i = LBound(parts) To UBound(parts)
        If Left$(parts(i), Len(prefix)) = prefix Then
            CiteWeave_LineValue = Mid$(parts(i), Len(prefix) + 1)
            Exit Function
        End If
    Next i
End Function

Private Function CiteWeave_Unescape(ByVal value As String) As String
    value = Replace(value, "\n", vbCrLf)
    value = Replace(value, "\\", "\")
    CiteWeave_Unescape = value
End Function

' Bookmark names in Word only accept letters, digits and underscores.
Private Function CiteWeave_SafeId(ByVal value As String) As String
    Dim index As Long, ch As String, result As String
    For index = 1 To Len(value)
        ch = Mid$(value, index, 1)
        If (ch >= "0" And ch <= "9") Or (ch >= "A" And ch <= "Z") Or _
           (ch >= "a" And ch <= "z") Or ch = "_" Then
            result = result & ch
        Else
            result = result & "_"
        End If
    Next index
    CiteWeave_SafeId = result
End Function

Private Function CiteWeave_HasStatus(ByVal payload As String, ByVal status As String) As Boolean
    CiteWeave_HasStatus = (InStr(payload, "STATUS=" & status) > 0)
End Function

Private Function CiteWeave_ErrorMessage(ByVal payload As String) As String
    Dim message As String
    message = CiteWeave_Unescape(CiteWeave_LineValue(payload, "MSG"))
    If Len(message) = 0 Then message = "Unknown error."
    CiteWeave_ErrorMessage = message
End Function

' Read an integer counter from the line payload (0 when missing or malformed).
Private Function CiteWeave_Count(ByVal payload As String, ByVal key As String) As Long
    Dim raw As String
    raw = CiteWeave_LineValue(payload, key)
    If Not IsNumeric(raw) Then Exit Function
    CiteWeave_Count = CLng(raw)
End Function

' Poll the picker session until the user confirms or cancels.
Private Function CiteWeave_WaitForPicker(ByVal pickId As String, ByRef payload As String) As Boolean
    Dim attempts As Long
    attempts = 0
    Do While attempts < 1200
        attempts = attempts + 1
        Application.StatusBar = "CiteWeave: waiting for the reference picker..."
        DoEvents
        Sleep 500
        payload = CiteWeave_Http("GET", "/macro/pick/status?id=" & pickId, "")
        If CiteWeave_HasStatus(payload, "OK") Then
            CiteWeave_WaitForPicker = True
            Exit Function
        End If
        If CiteWeave_HasStatus(payload, "CANCELLED") Then Exit Function
        If CiteWeave_HasStatus(payload, "UNKNOWN") Then Exit Function
    Loop
End Function

' Re-render the citations and rebuild the bibliography with the current style.
Private Sub CiteWeave_Renumber()
    Dim codes As String, payload As String
    codes = CiteWeave_CitationCodes()
    If Len(codes) = 0 Then Exit Sub
    payload = CiteWeave_Http("POST", "/macro/render", codes)
    If Not CiteWeave_HasStatus(payload, "OK") Then Exit Sub
    CiteWeave_UpdateCitationResults payload
    CiteWeave_RebuildBibliography payload
    CiteWeave_UpdateRefFields
End Sub

' Only refresh REF cross-reference fields: CiteWeave citation fields are custom
' ADDIN fields whose results would be wiped by a global Fields.Update.
Private Sub CiteWeave_UpdateRefFields()
    Dim index As Long, field As Field
    For index = 1 To ActiveDocument.Fields.Count
        Set field = ActiveDocument.Fields(index)
        If Left$(Trim$(field.Code.Text), 3) = "REF" Then
            On Error Resume Next
            field.Update
            On Error GoTo 0
        End If
    Next index
End Sub

' Create a citation field with a proper result (separator + text). Creating an
' empty ADDIN field leaves no separator, so Word drops Result.Text outside the
' field; build a temporary QUOTE field first, then swap its code.
Private Function CiteWeave_AddCitationField(ByVal code As String, ByVal text As String, _
        ByVal useSuper As Boolean) As Field
    Dim field As Field, res As Range
    Set field = ActiveDocument.Fields.Add(Selection.Range, 35, """x""", False)
    On Error Resume Next
    field.Update
    On Error GoTo 0
    field.Code.Text = " " & code & " "
    Set res = field.Result
    res.Text = text
    res.Font.Superscript = useSuper
    Set CiteWeave_AddCitationField = field
End Function

'------------------------------------------------------------------------------
' Document helpers
'------------------------------------------------------------------------------

Private Function CiteWeave_CitationCodes() As String
    Dim index As Long, field As Field, code As String, result As String
    For index = 1 To ActiveDocument.Fields.Count
        Set field = ActiveDocument.Fields(index)
        code = field.Code.Text
        If InStr(code, "CITEWEAVE_ITEM") > 0 Then
            If Len(result) > 0 Then result = result & vbLf
            result = result & Trim$(code)
        End If
    Next index
    CiteWeave_CitationCodes = result
End Function

Private Sub CiteWeave_UpdateCitationResults(ByVal payload As String)
    Dim count As Long, index As Long, target As Long, field As Field, newText As String
    Dim res As Range
    count = CLng(CiteWeave_LineValue(payload, "CITATION_COUNT"))
    target = 0
    For index = 1 To ActiveDocument.Fields.Count
        Set field = ActiveDocument.Fields(index)
        If InStr(field.Code.Text, "CITEWEAVE_ITEM") > 0 Then
            target = target + 1
            If target > count Then Exit For
            newText = CiteWeave_Unescape(CiteWeave_LineValue(payload, "CITE_" & CStr(target) & "_TEXT"))
            Set res = field.Result
            res.Text = newText
            res.Font.Superscript = (CiteWeave_LineValue(payload, "CITE_" & CStr(target) & "_SUPER") = "1")
        End If
    Next index
End Sub

Private Sub CiteWeave_RebuildBibliography(ByVal payload As String)
    Dim count As Long, index As Long, label As String, text As String, itemId As String
    Dim heading As String, cursorPos As Long, labelStart As Long, labelEnd As Long
    Dim target As Range, safeId As String

    count = CLng(CiteWeave_LineValue(payload, "BIB_COUNT"))
    If count <= 0 Then Exit Sub

    heading = CiteWeave_Unescape(CiteWeave_LineValue(payload, "BIB_HEADING"))
    If Len(heading) = 0 Then heading = "References"

    If ActiveDocument.Bookmarks.Exists(BIB_BOOKMARK) Then
        ActiveDocument.Bookmarks(BIB_BOOKMARK).Range.Delete
    End If

    Set target = ActiveDocument.Content
    target.Collapse 0
    target.InsertParagraphAfter
    target.Collapse 0
    cursorPos = target.Start

    If Len(heading) > 0 Then
        ActiveDocument.Range(cursorPos, cursorPos).InsertAfter heading & vbCr
        cursorPos = cursorPos + Len(heading) + 1
    End If

    For index = 1 To count
        label = CiteWeave_Unescape(CiteWeave_LineValue(payload, "BIB_" & CStr(index) & "_LABEL"))
        text = CiteWeave_Unescape(CiteWeave_LineValue(payload, "BIB_" & CStr(index) & "_TEXT"))
        itemId = CiteWeave_Unescape(CiteWeave_LineValue(payload, "BIB_" & CStr(index) & "_ITEM"))

        If Len(label) > 0 Then
            labelStart = cursorPos
            ActiveDocument.Range(cursorPos, cursorPos).InsertAfter label & " "
            cursorPos = cursorPos + Len(label) + 1
            labelEnd = cursorPos - 1
            If Len(itemId) > 0 Then
                safeId = CiteWeave_SafeId(itemId)
                On Error Resume Next
                ActiveDocument.Bookmarks.Add BOOKMARK_PREFIX & safeId, _
                    ActiveDocument.Range(labelStart, labelEnd)
                On Error GoTo 0
            End If
        End If

        ActiveDocument.Range(cursorPos, cursorPos).InsertAfter text & vbCr
        cursorPos = cursorPos + Len(text) + 1
    Next index

    On Error Resume Next
    ' 参考文献左对齐：避免继承正文的两端对齐，遇到 DOI 等长串时把上一行词间空格拉宽
    ActiveDocument.Range(target.Start, cursorPos).ParagraphFormat.Alignment = 0
    ActiveDocument.Bookmarks.Add BIB_BOOKMARK, ActiveDocument.Range(target.Start, cursorPos)
    On Error GoTo 0
End Sub

'------------------------------------------------------------------------------
' Macros
'------------------------------------------------------------------------------

' Insert the next citation queued inside CiteWeave at the current cursor.
Public Sub CiteWeave_InsertCitation()
    Dim payload As String, code As String, text As String, useSuper As Boolean
    Dim field As Field, endPos As Long

    payload = CiteWeave_Http("GET", "/macro/queue/next", "")
    If Not CiteWeave_HasStatus(payload, "OK") Then
        MsgBox "CiteWeave: " & CiteWeave_ErrorMessage(payload), vbExclamation, "CiteWeave"
        Exit Sub
    End If

    code = CiteWeave_Unescape(CiteWeave_LineValue(payload, "CODE"))
    text = CiteWeave_Unescape(CiteWeave_LineValue(payload, "TEXT"))
    useSuper = (CiteWeave_LineValue(payload, "SUPER") = "1")

    Set field = CiteWeave_AddCitationField(code, text, useSuper)
    endPos = field.Result.End + 1
    On Error Resume Next
    Selection.SetRange endPos, endPos
    On Error GoTo 0
End Sub

' Pick references inside the document: the CiteWeave picker window opens,
' the macro waits for the selection and then writes the citation itself
' (no automation of Word is needed while the macro is running).
Public Sub CiteWeave_PickCitation()
    Dim keyword As String, payload As String, pickId As String
    Dim code As String, text As String, useSuper As Boolean
    Dim field As Field, endPos As Long

    keyword = InputBox("Search the CiteWeave library (leave empty to list recent items):", _
        "CiteWeave insert citation", "")
    If StrPtr(keyword) = 0 Then Exit Sub

    payload = CiteWeave_Http("POST", "/macro/pick", keyword)
    If Not CiteWeave_HasStatus(payload, "PENDING") Then
        MsgBox "CiteWeave: " & CiteWeave_ErrorMessage(payload), vbExclamation, "CiteWeave"
        Exit Sub
    End If
    pickId = CiteWeave_LineValue(payload, "PICK_ID")
    If Len(pickId) = 0 Then Exit Sub

    payload = ""
    If Not CiteWeave_WaitForPicker(pickId, payload) Then
        Application.StatusBar = False
        Exit Sub
    End If
    Application.StatusBar = False

    code = CiteWeave_Unescape(CiteWeave_LineValue(payload, "CODE"))
    text = CiteWeave_Unescape(CiteWeave_LineValue(payload, "TEXT"))
    useSuper = (CiteWeave_LineValue(payload, "SUPER") = "1")
    If Len(code) = 0 Then Exit Sub

    Set field = CiteWeave_AddCitationField(code, text, useSuper)
    endPos = field.Result.End + 1
    On Error Resume Next
    Selection.SetRange endPos, endPos
    On Error GoTo 0

    ' Renumber the citations in citation order and rebuild the bibliography.
    CiteWeave_Renumber
End Sub

' Search the CiteWeave library without inserting anything.
Public Sub CiteWeave_SearchLibrary()
    Dim keyword As String, payload As String, count As Long, index As Long
    Dim title As String, authors As String, year As String, venue As String, result As String

    keyword = InputBox("Search the CiteWeave library:", "CiteWeave library search", "")
    If StrPtr(keyword) = 0 Then Exit Sub

    payload = CiteWeave_Http("POST", "/macro/library", keyword)
    If Not CiteWeave_HasStatus(payload, "OK") Then
        MsgBox "CiteWeave: " & CiteWeave_ErrorMessage(payload), vbExclamation, "CiteWeave"
        Exit Sub
    End If

    count = CiteWeave_Count(payload, "COUNT")
    If count <= 0 Then
        MsgBox "CiteWeave: no matching reference in the library.", vbInformation, "CiteWeave"
        Exit Sub
    End If

    For index = 1 To count
        title = CiteWeave_Unescape(CiteWeave_LineValue(payload, "LIB_" & CStr(index) & "_TITLE"))
        authors = CiteWeave_Unescape(CiteWeave_LineValue(payload, "LIB_" & CStr(index) & "_AUTHORS"))
        year = CiteWeave_Unescape(CiteWeave_LineValue(payload, "LIB_" & CStr(index) & "_YEAR"))
        venue = CiteWeave_Unescape(CiteWeave_LineValue(payload, "LIB_" & CStr(index) & "_VENUE"))
        result = result & CStr(index) & ". " & title & vbCr
        If Len(authors) > 0 Then result = result & "    " & authors
        If Len(year) > 0 Then result = result & " (" & year & ")"
        If Len(venue) > 0 Then result = result & " - " & venue
        result = result & vbCr & vbCr
    Next index

    MsgBox "CiteWeave library (" & CStr(count) & "):" & vbCr & vbCr & result, vbInformation, "CiteWeave"
End Sub

' Re-render every citation in the document with the current CiteWeave style.
Public Sub CiteWeave_Refresh()
    Dim payload As String, codes As String
    codes = CiteWeave_CitationCodes()
    If Len(codes) = 0 Then
        MsgBox "CiteWeave: no citation field found in this document.", vbInformation, "CiteWeave"
        Exit Sub
    End If
    payload = CiteWeave_Http("POST", "/macro/render", codes)
    If Not CiteWeave_HasStatus(payload, "OK") Then
        MsgBox "CiteWeave: " & CiteWeave_ErrorMessage(payload), vbExclamation, "CiteWeave"
        Exit Sub
    End If
    CiteWeave_UpdateCitationResults payload
    CiteWeave_RebuildBibliography payload
    CiteWeave_UpdateRefFields
End Sub

' Rebuild only the bibliography list of the document.
Public Sub CiteWeave_InsertBibliography()
    Dim payload As String, codes As String
    codes = CiteWeave_CitationCodes()
    If Len(codes) = 0 Then
        MsgBox "CiteWeave: no citation field found in this document.", vbInformation, "CiteWeave"
        Exit Sub
    End If
    payload = CiteWeave_Http("POST", "/macro/render", codes)
    If Not CiteWeave_HasStatus(payload, "OK") Then
        MsgBox "CiteWeave: " & CiteWeave_ErrorMessage(payload), vbExclamation, "CiteWeave"
        Exit Sub
    End If
    CiteWeave_RebuildBibliography payload
End Sub

' Insert a cross reference (REF field) pointing to a bibliography entry.
Public Sub CiteWeave_InsertCrossReference()
    Dim bookmark As Bookmark, names As String, index As Long, choice As String
    Dim target As String, field As Field

    For Each bookmark In ActiveDocument.Bookmarks
        If Left$(bookmark.Name, Len(BOOKMARK_PREFIX)) = BOOKMARK_PREFIX Then
            index = index + 1
            names = names & index & ". " & bookmark.Name & vbCr
        End If
    Next bookmark

    If index = 0 Then
        MsgBox "CiteWeave: no bibliography bookmark found. Run CiteWeave_InsertBibliography first.", _
            vbInformation, "CiteWeave"
        Exit Sub
    End If

    choice = InputBox("Choose a bibliography entry:" & vbCr & vbCr & names, "CiteWeave cross reference")
    If Len(choice) = 0 Then Exit Sub
    If Not IsNumeric(choice) Then Exit Sub
    If CLng(choice) < 1 Or CLng(choice) > index Then Exit Sub

    index = 0
    For Each bookmark In ActiveDocument.Bookmarks
        If Left$(bookmark.Name, Len(BOOKMARK_PREFIX)) = BOOKMARK_PREFIX Then
            index = index + 1
            If index = CLng(choice) Then target = bookmark.Name
        End If
    Next bookmark
    If Len(target) = 0 Then Exit Sub

    Set field = ActiveDocument.Fields.Add(Selection.Range, -1, "REF " & target & " \h", False)
    field.Update
    On Error Resume Next
    Selection.SetRange field.Result.End + 1, field.Result.End + 1
    On Error GoTo 0
End Sub

' List the citations stored in the current document.
Public Sub CiteWeave_ShowCitations()
    Dim index As Long, field As Field, text As String, result As String
    For index = 1 To ActiveDocument.Fields.Count
        Set field = ActiveDocument.Fields(index)
        If InStr(field.Code.Text, "CITEWEAVE_ITEM") > 0 Then
            text = field.Result.Text
            result = result & index & ". " & text & vbCr
        End If
    Next index
    If Len(result) = 0 Then
        MsgBox "CiteWeave: no citation field found in this document.", vbInformation, "CiteWeave"
    Else
        MsgBox "Citations in this document:" & vbCr & vbCr & result, vbInformation, "CiteWeave"
    End If
End Sub
