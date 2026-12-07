import { useState, useEffect, useRef, useCallback } from "react";
import { useParams } from "react-router-dom";
import MDEditor from "@uiw/react-md-editor";
import { useQueryClient } from "@tanstack/react-query";
import { useProject } from "../hooks/useProject";
import { useSegments, useToggleIgnore } from "../hooks/useSegments";
import {
  useTriggerTranslate,
  useTranslateStatus,
} from "../hooks/useTranslation";
import * as api from "../api/client";
import LanguageSelector from "../components/LanguageSelector";
import TranslationProgress from "../components/TranslationProgress";
import SegmentTable from "../components/SegmentTable";
import ExportProgressDialog from "../components/ExportProgressDialog";
import { Eye, PenLine, List, Download, ImageIcon, Scissors, ChevronDown, Check, X, Copy, ExternalLink, Maximize2, Minimize2, Save } from "lucide-react";
import * as React from "react";
import axios from "axios";
import mermaid from "mermaid";
import { remarkMathPlugin, rehypeKatexPlugin } from "../markdown/katex";

type Mode = "preview" | "edit" | "segments";

const AUTO_SAVE_DELAY_MS = 15000;

const PROVIDERS = [
  { id: "minimax", name: "MiniMax" },
  { id: "openl", name: "OpenL" },
];

const MermaidCode = ({ code }: { code: string }) => {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const [svg, setSvg] = React.useState<string>("");
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    const renderChart = async () => {
      try {
        mermaid.initialize({
          startOnLoad: false,
          theme: "default",
          securityLevel: "loose",
        });
        const id = `mermaid-svg-${Math.random().toString(36).substring(2, 9)}`;
        const { svg: renderedSvg } = await mermaid.render(id, code);
        if (active) {
          setSvg(renderedSvg);
          setError(null);
        }
      } catch (err: any) {
        if (active) {
          setError(err.message || "Failed to render mermaid diagram");
        }
      }
    };

    renderChart();
    return () => {
      active = false;
    };
  }, [code]);

  if (error) {
    return (
      <div className="p-4 my-2 border border-red-200 bg-red-50 text-red-700 rounded text-xs">
        <div className="font-semibold mb-1">Mermaid Render Error:</div>
        <pre className="overflow-x-auto whitespace-pre-wrap">{code}</pre>
        <div className="mt-1 text-[10px] text-red-500">{error}</div>
      </div>
    );
  }

  if (!svg) {
    return <div className="p-4 text-xs text-gray-400">Rendering diagram...</div>;
  }

  return (
    <div
      ref={containerRef}
      className="flex justify-center my-4 overflow-x-auto bg-white p-4 border border-gray-100 rounded-lg shadow-sm"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
};

const getCodeText = (children: any): string => {
  if (children === null || children === undefined) return "";
  if (typeof children === "string") return children;
  if (typeof children === "number") return String(children);
  if (Array.isArray(children)) {
    return children.map(getCodeText).join("");
  }
  if (typeof children === "object") {
    if (children.props && children.props.children !== undefined) {
      return getCodeText(children.props.children);
    }
    if (children.value !== undefined) {
      return String(children.value);
    }
  }
  return "";
};

const renderCode = ({ className, children, ...props }: any) => {
  const match = /language-(\w+)/.exec(className || "");
  const isMermaid = match && match[1] === "mermaid";
  if (isMermaid) {
    const codeStr = getCodeText(children).replace(/\n$/, "");
    return <MermaidCode code={codeStr} />;
  }
  return <code className={className} {...props}>{children}</code>;
};

const codeComponent = {
  code: renderCode
};

export default function MarkdownProject() {
  const { id } = useParams<{ id: string }>();
  const projectId = Number(id);
  const qc = useQueryClient();

  const { data: project, isLoading } = useProject(projectId);
  const triggerTranslate = useTriggerTranslate(projectId);
  const { data: status } = useTranslateStatus(projectId);

  const [mode, setMode] = useState<Mode>("preview");
  const [content, setContent] = useState("");
  const latestContentRef = useRef("");
  const initializedProjectIdRef = useRef<number | null>(null);
  const [saved, setSaved] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [lang, setLang] = useState(project?.target_lang || "");
  const [provider, setProvider] = useState("minimax");
  const [msg, setMsg] = useState("");
  const [exportOpen, setExportOpen] = useState(false);
  const exportRef = useRef<HTMLDivElement>(null);
  const [exportJobId, setExportJobId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState(false);
  const [nameInput, setNameInput] = useState("");
  const [publishing, setPublishing] = useState(false);
  const [copiedShare, setCopiedShare] = useState(false);

  const handlePublishToggle = async () => {
    if (!project) return;
    setPublishing(true);
    try {
      if (project.is_published) {
        await api.unpublishProject(projectId);
      } else {
        await api.publishProject(projectId);
      }
      qc.invalidateQueries({ queryKey: ["project", projectId] });
    } catch (err: any) {
      alert("Action failed: " + (err?.response?.data?.detail || err.message));
    } finally {
      setPublishing(false);
    }
  };

  const handleCopyShareLink = () => {
    if (!project || !project.share_code) return;
    const link = `${window.location.origin}/share/${project.share_code}`;
    navigator.clipboard.writeText(link);
    setCopiedShare(true);
    setTimeout(() => setCopiedShare(false), 2000);
  };

  // Close export dropdown on outside click / escape
  useEffect(() => {
    if (!exportOpen) return;
    const close = (e: MouseEvent) => {
      if (exportRef.current && !exportRef.current.contains(e.target as Node)) setExportOpen(false);
    };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setExportOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [exportOpen]);

  // Segments state
  const [page, setPage] = useState(1);
  const { data: segData } = useSegments(projectId, page);
  const toggleIgnore = useToggleIgnore(projectId);

  // Hydrate editor content only once per project so background refetches never overwrite active edits
  useEffect(() => {
    if (!project) return;
    if (initializedProjectIdRef.current !== project.id) {
      const initial = project.markdown_content || "";
      initializedProjectIdRef.current = project.id;
      latestContentRef.current = initial;
      setContent(initial);
      setSaved(true);
      setSaveError(false);
      if (project.target_lang) setLang(project.target_lang);
    } else if (!lang && project.target_lang) {
      setLang(project.target_lang);
    }
  }, [project, lang]);

  // Auto-refresh segments when translate completes
  useEffect(() => {
    if (status?.status === "translated") {
      qc.invalidateQueries({ queryKey: ["segments", projectId] });
      qc.invalidateQueries({ queryKey: ["project", projectId] });
    }
  }, [status?.status, projectId, qc]);

  // Save markdown content to backend without clobbering in-flight local edits
  const doSave = useCallback(async (text: string) => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = undefined;
    }
    setSaving(true);
    setSaveError(false);
    try {
      await api.updateMarkdownContent(projectId, text);
      // Update cached project markdown directly without overwriting local editor state
      qc.setQueryData(["project", projectId], (prev: any) =>
        prev ? { ...prev, markdown_content: text } : prev
      );
      qc.invalidateQueries({ queryKey: ["segments", projectId] });
      // Only mark as saved if the user hasn't typed newer changes while saving
      if (latestContentRef.current === text) {
        setSaved(true);
      }
      return true;
    } catch {
      setSaveError(true);
      return false;
    } finally {
      setSaving(false);
    }
  }, [projectId, qc]);

  const handleManualSave = useCallback(() => {
    if (saving) return;
    void doSave(latestContentRef.current);
  }, [doSave, saving]);

  const handleEditorChange = useCallback((val?: string) => {
    const text = val || "";
    latestContentRef.current = text;
    setContent(text);
    setSaved(false);
    setSaveError(false);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      void doSave(latestContentRef.current);
    }, AUTO_SAVE_DELAY_MS);
  }, [doSave]);

  // Cmd/Ctrl+S shortcut in edit mode
  useEffect(() => {
    if (mode !== "edit") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        handleManualSave();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mode, handleManualSave]);

  // Warn before closing/reloading if there are unsaved changes
  useEffect(() => {
    if (saved) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [saved]);

  const handleModeChange = (newMode: Mode) => {
    if (mode === "edit" && !saved) {
      void doSave(latestContentRef.current);
    }
    setMode(newMode);
  };

  useEffect(() => {
    return () => { if (saveTimer.current) clearTimeout(saveTimer.current); };
  }, []);

  const handleImageUpload = () => {
    const input = document.createElement("input");
    input.type = "file"; input.accept = "image/*";
    input.onchange = async (e: any) => {
      const file = e.target?.files?.[0];
      if (!file) return;
      const width = prompt("Image width? (e.g. 400 or 50%)", "400");
      const form = new FormData(); form.append("file", file);
      try {
        const res = await axios.post("/api/images/upload", form);
        const sizeAttr = width && /^\d/.test(width) ? `width="${width}"` : `width="400"`;
        const next = latestContentRef.current + `\n<img src="${res.data.url}" ${sizeAttr} alt="${file.name}" />\n`;
        latestContentRef.current = next;
        setContent(next);
        setSaved(false);
        void doSave(next);
      } catch { /* silent */ }
    };
    input.click();
  };

  const handleTranslate = () => {
    if (!lang) return;
    setMsg("");
    triggerTranslate.mutate(
      { targetLang: lang, provider },
      {
        onSuccess: (data: any) => {
          setMsg(data.total_count === 0
            ? `All already translated to ${lang}.`
            : `Translated ${data.translated_count} to ${lang}.`);
        },
        onError: (err: any) => setMsg(`Error: ${err?.response?.data?.detail || err.message}`),
      }
    );
  };

  const [wideMode, setWideMode] = useState<boolean>(() => {
    return localStorage.getItem("creator_wide_mode") === "true";
  });

  const toggleWideMode = () => {
    setWideMode((prev) => {
      const next = !prev;
      localStorage.setItem("creator_wide_mode", String(next));
      return next;
    });
  };

  const handleExport = async (exportLang: string) => {
    setExportOpen(false);
    try {
      if (!saved) {
        const ok = await doSave(latestContentRef.current);
        if (!ok) {
          alert("Please save your markdown changes before exporting.");
          return;
        }
      }
      const orientation = wideMode ? "landscape" : "portrait";
      const res = await api.startExport(projectId, exportLang, orientation);
      setExportJobId(res.job_id);
    } catch (err: any) {
      alert("Export failed: " + (err?.response?.data?.detail || err.message));
    }
  };

  if (isLoading || !project) {
    return <div className="max-w-5xl mx-auto px-4 py-10 text-gray-400">Loading...</div>;
  }

  const pendingCount = status ? status.total_count - status.translated_count : 0;
  const modes: { key: Mode; icon: React.ReactNode; label: string }[] = [
    { key: "preview", icon: <Eye className="w-4 h-4" />, label: "Preview" },
    { key: "edit", icon: <PenLine className="w-4 h-4" />, label: "Edit" },
    { key: "segments", icon: <List className="w-4 h-4" />, label: "Segments" },
  ];

  return (
    <div className="h-[calc(100vh-3.5rem)] flex flex-col">
      {/* Top bar — fixed, content centered */}
      <div className="border-b border-gray-200 bg-white shrink-0">
        <div className={`${wideMode ? "max-w-7xl" : "max-w-5xl"} mx-auto flex items-center gap-3 flex-wrap px-4 py-3 transition-all duration-200`}>
          {editingName ? (
            <form onSubmit={async (e) => {
              e.preventDefault();
              if (nameInput.trim()) {
                await api.updateProject(projectId, { name: nameInput.trim() });
                qc.invalidateQueries({ queryKey: ["project", projectId] });
              }
              setEditingName(false);
            }} className="flex items-center gap-1">
              <input value={nameInput} onChange={(e) => setNameInput(e.target.value)}
                className="text-lg font-bold border-b-2 border-blue-400 bg-transparent outline-none w-64 px-1" autoFocus />
              <button type="submit" className="p-0.5 text-green-600"><Check className="w-4 h-4" /></button>
              <button type="button" onClick={() => setEditingName(false)} className="p-0.5 text-gray-400"><X className="w-4 h-4" /></button>
            </form>
          ) : (
            <h1 className="text-lg font-bold truncate max-w-xs cursor-pointer hover:text-blue-600"
              onClick={() => { setNameInput(project.name); setEditingName(true); }}
              title="Click to rename">
              {project.name}
            </h1>
          )}

          {/* Mode tabs */}
          <div className="flex items-center bg-gray-100 rounded-lg p-0.5">
            {modes.map((m) => (
              <button
                key={m.key}
                onClick={() => handleModeChange(m.key)}
                className={`flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${mode === m.key ? "bg-white text-gray-900 shadow-sm" : "text-gray-500 hover:text-gray-700"
                  }`}
              >
                {m.icon} {m.label}
              </button>
            ))}
          </div>

          {/* Wide Mode Toggle */}
          <button
            onClick={toggleWideMode}
            title={wideMode ? "Switch to standard width" : "Switch to wide width"}
            className={`flex items-center gap-1 px-2.5 py-1.5 border rounded-md text-xs font-medium transition-all cursor-pointer ${
              wideMode
                ? "bg-blue-50 border-blue-200 text-blue-700 font-semibold"
                : "border-gray-200 text-gray-600 hover:bg-gray-50"
            }`}
          >
            {wideMode ? (
              <>
                <Minimize2 className="w-3.5 h-3.5 text-blue-600" />
                <span>Standard</span>
              </>
            ) : (
              <>
                <Maximize2 className="w-3.5 h-3.5 text-gray-400" />
                <span>Wide Mode</span>
              </>
            )}
          </button>

          <div className="flex-1" />

          {/* Edit-only toolbar */}
          {mode === "edit" && (
            <>
              <span className={`text-xs ${saveError ? "text-red-600" : saving ? "text-blue-600" : saved ? "text-green-600" : "text-amber-600"}`}>
                {saveError ? "Save failed" : saving ? "Saving..." : saved ? "Saved" : "Unsaved"}
              </span>
              <button
                onClick={handleManualSave}
                disabled={saving || (saved && !saveError)}
                title="Save changes (Ctrl/Cmd + S)"
                className={`flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded border transition-colors ${
                  saving || (saved && !saveError)
                    ? "border-gray-200 text-gray-400 bg-gray-50 cursor-default"
                    : "border-blue-600 bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
                }`}
              >
                <Save className="w-3.5 h-3.5" />
                <span>{saving ? "Saving..." : "Save"}</span>
              </button>
              <button onClick={handleImageUpload} className="p-1.5 border rounded hover:bg-gray-50" title="Upload image">
                <ImageIcon className="w-3.5 h-3.5" />
              </button>
              <button onClick={() => {
                const next = latestContentRef.current + "\n---newpage---\n";
                latestContentRef.current = next;
                setContent(next);
                setSaved(false);
                void doSave(next);
              }} className="p-1.5 border rounded hover:bg-gray-50" title="Page break">
                <Scissors className="w-3.5 h-3.5" />
              </button>
            </>
          )}

          {mode === "segments" && (
            <>
              <LanguageSelector value={lang || project.target_lang || ""} onChange={setLang} />
              <select
                value={provider}
                onChange={(e) => setProvider(e.target.value)}
                className="border border-gray-300 rounded px-2 py-1.5 text-xs bg-white"
              >
                {PROVIDERS.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
              <button
                onClick={handleTranslate}
                disabled={!lang || triggerTranslate.isPending}
                className="px-3 py-1.5 bg-blue-600 text-white text-xs rounded hover:bg-blue-700 disabled:opacity-50"
              >
                {triggerTranslate.isPending ? "..." : `Translate${pendingCount > 0 ? ` (${pendingCount})` : ""}`}
              </button>
            </>
          )}

          {/* Export dropdown — not on edit tab */}
          {mode !== "edit" && (
            <div className="relative" ref={exportRef}>
              <button
                onClick={() => setExportOpen(!exportOpen)}
                className="flex items-center gap-1 px-3 py-1.5 bg-green-600 text-white text-xs rounded hover:bg-green-700"
              >
                <Download className="w-3.5 h-3.5" />
                PDF{wideMode ? " (Landscape)" : ""}
                <ChevronDown className="w-3 h-3" />
              </button>
              {exportOpen && (
                <div className="absolute right-0 top-full mt-1 bg-white border border-gray-200 rounded-lg shadow-lg z-20 py-1 min-w-[180px]">
                  <div className="px-3 py-1 text-xs text-gray-400 flex items-center justify-between">
                    <span>Download PDF</span>
                    <span className="text-[10px] text-gray-400 font-mono">{wideMode ? "Landscape" : "Portrait"}</span>
                  </div>
                  <button
                    onClick={() => handleExport(project.source_lang)}
                    className="w-full text-left px-3 py-1.5 text-sm hover:bg-gray-50 flex items-center justify-between"
                  >
                    {project.source_lang}
                    <span className="text-xs text-gray-400">original</span>
                  </button>
                  {project.available_languages.map((l: string) => (
                    <button
                      key={l}
                      onClick={() => handleExport(l)}
                      className="w-full text-left px-3 py-1.5 text-sm hover:bg-gray-50 flex items-center justify-between"
                    >
                      {l}
                      <span className="text-xs text-green-600">translated</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>


      {/* Publishing Card */}
      <div className="bg-slate-50 border-b border-slate-200 px-4 py-2 flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-4 flex-wrap">
          <div className="flex items-center gap-1.5">
            <span className={`w-2 h-2 rounded-full ${project.is_published ? "bg-green-500 animate-pulse" : "bg-slate-300"}`} />
            <span className="text-xs font-semibold text-slate-800">
              {project.is_published ? "Published" : "Private"}
            </span>
          </div>
          {project.is_published && project.share_code && (
            <div className="flex items-center gap-2 text-xs">
              <span className="font-mono bg-white border border-slate-200 px-2 py-0.5 rounded text-slate-600 select-all font-medium">
                {`${window.location.origin}/share/${project.share_code}`}
              </span>
              <button
                onClick={handleCopyShareLink}
                className="p-1 hover:bg-slate-200 rounded border border-slate-200 bg-white text-slate-500 hover:text-slate-800 transition-colors cursor-pointer"
                title="Copy share link"
              >
                {copiedShare ? <Check className="w-3 h-3 text-green-600" /> : <Copy className="w-3 h-3" />}
              </button>
              <a
                href={`/share/${project.share_code}`}
                target="_blank"
                rel="noreferrer"
                className="p-1 hover:bg-slate-200 rounded border border-slate-200 bg-white text-slate-500 hover:text-slate-800 transition-colors flex items-center gap-1 cursor-pointer"
                title="Open public page"
              >
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          )}
        </div>
        <button
          onClick={handlePublishToggle}
          disabled={publishing}
          className={`px-3 py-1 rounded text-[11px] font-bold shadow-sm transition-all active:scale-[0.98] cursor-pointer ${
            project.is_published
              ? "bg-white border border-slate-300 text-slate-700 hover:bg-slate-100"
              : "bg-blue-600 text-white hover:bg-blue-700"
          }`}
        >
          {publishing ? "..." : project.is_published ? "Unpublish" : "Publish"}
        </button>
      </div>

      {/* Messages + progress (above scroll area) */}
      {msg && (
        <div className={`text-xs px-4 py-1.5 shrink-0 ${msg.startsWith("Error") ? "bg-red-50 text-red-600" : "bg-green-50 text-green-700"}`}>
          {msg}
        </div>
      )}
      {mode === "segments" && status && status.total_count > 0 && (
        <div className="px-4 pt-2 shrink-0">
          <TranslationProgress translatedCount={status.translated_count} totalCount={status.total_count} status={status.status} />
        </div>
      )}

      {/* Content area */}
      {mode === "preview" && (
        <div className="flex-1 overflow-auto px-4 py-4">
          <div className={`${wideMode ? "max-w-7xl" : "max-w-4xl"} mx-auto border border-gray-200 rounded-lg bg-white p-6 transition-all duration-200`}>
            <MDEditor.Markdown source={content || "*No content yet*"} components={codeComponent} remarkPlugins={[remarkMathPlugin]} rehypePlugins={[rehypeKatexPlugin]} />
          </div>
        </div>
      )}

      {mode === "edit" && (
        <div className="flex-1 overflow-hidden">
          <MDEditor
            value={content}
            onChange={handleEditorChange}
            height="100%"
            visibleDragbar={false}
            previewOptions={{ components: codeComponent, remarkPlugins: [remarkMathPlugin], rehypePlugins: [rehypeKatexPlugin] }}
          />
        </div>
      )}

      {mode === "segments" && (
        <div className="flex-1 overflow-auto px-4 py-4">
          <div className="max-w-5xl mx-auto">
            {segData && (
              <SegmentTable
                segments={segData.items}
                page={segData.page}
                pageSize={segData.page_size}
                total={segData.total}
                onPageChange={setPage}
                onToggleIgnore={(segId, ignored) => toggleIgnore.mutate({ segId, ignored })}
              />
            )}
          </div>
        </div>
      )}

      {exportJobId && (
        <ExportProgressDialog
          projectId={projectId}
          jobId={exportJobId}
          onClose={() => setExportJobId(null)}
        />
      )}
    </div>
  );
}
