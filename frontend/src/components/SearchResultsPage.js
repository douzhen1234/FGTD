import React, { useState, useRef, useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import * as XLSX from 'xlsx';

const OBJECTIVE_SORT_METRICS = [
  { key: 'Citations', label: 'Citations' },
  { key: 'Samples', label: 'Samples' },
  { key: 'Date', label: 'Date' },
  { key: 'Assay_Type', label: 'Assay_Type' },
  { key: 'Has_Raw_Data', label: 'Has_Raw_Data' },
  { key: 'GPL', label: 'GPL' },
  { key: 'Supplementary Files', label: 'Supplementary Files' },
];

const FIXED_COLUMNS = [
  'PMID',
  'Title',
  'GSE',
  'Assay_Type',
  'Has_Raw_Data',
  'Age_Info',
  'Sample_Groups',
  'Citations',
  'Samples',
  'Date',
  'GPL',
  'Platform',
  'Supplementary Files',
  'Organisms',
  'Study_Type_Extracted',
  'Summary',
  'Series Matrix Link',
  'SOFT formatted family file(s) Link',
  'MINiML formatted family file(s) Link',
  'BioProject link',
  'Geo2R',
  'Other link and GDV',
  'SRA Run Selector',
];

function parseDateTimestamp(val) {
  if (!val) return null;
  const s = String(val).trim();
  if (!s || s === 'Not found' || s === 'None') return null;
  let iso = s;
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(s)) {
    const [d, m, y] = s.split('/');
    iso = `${y}-${m}-${d}`;
  } else {
    iso = s.replace(/\//g, '-');
  }
  const ts = Date.parse(iso);
  return Number.isNaN(ts) ? null : ts;
}

function isEmptyPlaceholder(val) {
  if (val === null || val === undefined) return true;
  const s = String(val).trim();
  return s === '' || s === 'Not found' || s === 'None' || s === 'N/A' || s === 'No' || s === 'No (no matrix)' || s === 'Matrix unavailable';
}

function compareObjectiveRows(rowA, rowB, sortKey, direction) {
  const dir = direction === 'asc' ? 1 : -1;
  const aRaw = rowA[sortKey];
  const bRaw = rowB[sortKey];

  if (sortKey === 'Citations' || sortKey === 'Samples') {
    const aNum = Number(aRaw);
    const bNum = Number(bRaw);
    const aValid = !Number.isNaN(aNum);
    const bValid = !Number.isNaN(bNum);
    if (!aValid && !bValid) return 0;
    if (!aValid) return 1;
    if (!bValid) return -1;
    return (aNum - bNum) * dir;
  }

  if (sortKey === 'Date') {
    const aTs = parseDateTimestamp(aRaw);
    const bTs = parseDateTimestamp(bRaw);
    if (aTs === null && bTs === null) return 0;
    if (aTs === null) return 1;
    if (bTs === null) return -1;
    return (aTs - bTs) * dir;
  }

  const aStr = aRaw === null || aRaw === undefined ? '' : String(aRaw).trim();
  const bStr = bRaw === null || bRaw === undefined ? '' : String(bRaw).trim();
  const aEmpty = isEmptyPlaceholder(aStr);
  const bEmpty = isEmptyPlaceholder(bStr);
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;
  if (bEmpty) return -1;

  return aStr.localeCompare(bStr, undefined, { numeric: true, sensitivity: 'base' }) * dir;
}

function assayBadgeColors(assay) {
  const s = String(assay || '');
  if (s === 'Bulk RNA-seq') return { bg: '#2563eb', fg: '#ffffff' };
  if (s === 'scRNA-seq') return { bg: '#7c3aed', fg: '#ffffff' };
  if (s === 'Microarray') return { bg: '#d97706', fg: '#ffffff' };
  if (s.startsWith('Methylation')) return { bg: '#0891b2', fg: '#ffffff' };
  if (s === 'miRNA-seq') return { bg: '#059669', fg: '#ffffff' };
  if (s === 'ChIP/ATAC-seq') return { bg: '#db2777', fg: '#ffffff' };
  return { bg: '#475569', fg: '#ffffff' };
}

function SearchResultsPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const tableRef = useRef();
  const { results, isDarkMode, searchQuery, keywords, meshTerms, filters } = location.state || {};

  const [expandedSummaries, setExpandedSummaries] = useState(new Set());
  const [showAllRows, setShowAllRows] = useState(false);
  const [hoveredRow, setHoveredRow] = useState(null);
  const [sortConfig, setSortConfig] = useState({ key: 'Citations', direction: 'desc' });

  const rawDataframe = useMemo(() => (results && Array.isArray(results.dataframe) ? results.dataframe : []), [results]);

  const ORDERED_COLUMNS = useMemo(() => {
    if (!rawDataframe.length) return FIXED_COLUMNS;
    const allColumns = Object.keys(rawDataframe[0] || {});
    const dynamicColumns = allColumns.filter((col) => !FIXED_COLUMNS.includes(col) && col !== 'Vector');
    return [...FIXED_COLUMNS.filter((c) => allColumns.includes(c)), ...dynamicColumns];
  }, [rawDataframe]);

  const sortedDataframe = useMemo(() => {
    if (!rawDataframe.length || !sortConfig.key) return rawDataframe;
    return [...rawDataframe].sort((a, b) => compareObjectiveRows(a, b, sortConfig.key, sortConfig.direction));
  }, [rawDataframe, sortConfig]);

  const handleSort = (colKey) => {
    setSortConfig((prev) => {
      if (prev.key === colKey) {
        return { key: colKey, direction: prev.direction === 'desc' ? 'asc' : 'desc' };
      }
      const defaultDir = colKey === 'Citations' || colKey === 'Samples' || colKey === 'Date' || colKey === 'Has_Raw_Data' ? 'desc' : 'asc';
      return { key: colKey, direction: defaultDir };
    });
  };

  const handleNewAnalysis = () => {
    navigate('/', { state: { isDarkMode } });
  };

  const handleExportExcel = () => {
    if (!sortedDataframe.length) return;
    const exportCols = ORDERED_COLUMNS.filter((c) => c !== 'Vector');
    const sheetRows = [exportCols];

    sortedDataframe.forEach((row) => {
      const vals = exportCols.map((col) => {
        const raw = row[col];
        if (col === 'Citations' || col === 'Samples') {
          const n = Number(raw);
          return Number.isNaN(n) ? 0 : n;
        }
        const strVal = raw === null || raw === undefined ? '' : String(raw).trim();
        if (col === 'GSE' && /^GSE\d+$/i.test(strVal)) {
          return {
            t: 's',
            v: strVal.toUpperCase(),
            l: { Target: `https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=${strVal.toUpperCase()}` },
          };
        }
        if (col === 'PMID' && /^\d+$/.test(strVal)) {
          return {
            t: 's',
            v: strVal,
            l: { Target: `https://pubmed.ncbi.nlm.nih.gov/${strVal}` },
          };
        }
        if (col === 'BioProject link' && /^PRJ[A-Z0-9]+$/i.test(strVal)) {
          return {
            t: 's',
            v: strVal,
            l: { Target: `https://www.ncbi.nlm.nih.gov/bioproject/${strVal}` },
          };
        }
        if (strVal.startsWith('http')) {
          return {
            t: 's',
            v: strVal,
            l: { Target: strVal },
          };
        }
        return strVal;
      });
      sheetRows.push(vals);
    });

    const ws = XLSX.utils.aoa_to_sheet(sheetRows);
    if (ws['!ref']) {
      ws['!autofilter'] = { ref: ws['!ref'] };
    }
    ws['!cols'] = exportCols.map((col) => {
      if (col === 'Title' || col === 'Summary' || col === 'Platform') return { wch: 42 };
      if (col === 'Sample_Groups' || col === 'Age_Info') return { wch: 32 };
      if (col === 'Citations' || col === 'Samples' || col === 'Date' || col === 'PMID' || col === 'GSE') return { wch: 14 };
      if (col === 'Assay_Type' || col === 'Has_Raw_Data') return { wch: 16 };
      if (col === 'GPL' || col === 'Supplementary Files') return { wch: 22 };
      return { wch: 20 };
    });
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'GEO Datasets');
    XLSX.writeFile(wb, 'fgtd_results_sorted.xlsx');
  };

  const handleContinueAnalysis = () => {
    const allRowsIndices = Array.from(Array(sortedDataframe.length).keys());
    setExpandedSummaries(new Set(allRowsIndices));
    setShowAllRows(true);

    setTimeout(() => {
      const tableElement = tableRef.current;
      if (!tableElement) {
        console.error('Table reference is invalid or table is not rendered.');
        return;
      }

      const tableClone = tableElement.cloneNode(true);
      tableClone.querySelectorAll('.no-export-btn').forEach((btn) => btn.remove());
      const tableHTML = tableClone.outerHTML;

      navigate('/analysis', { state: { tableHTML, rawData: sortedDataframe, isDarkMode } });
    }, 100);
  };

  if (!results || !results.dataframe) {
    return <div style={{ padding: '24px' }}>No results to display.</div>;
  }

  const truncateText = (text, maxLength = 80) => {
    if (text === null || text === undefined) return '';
    const strText = String(text);
    if (strText.length <= maxLength) return strText;
    return strText.slice(0, maxLength) + '...';
  };

  const toggleSummaryExpand = (rowIndex) => {
    setExpandedSummaries((prev) => {
      const newSet = new Set(prev);
      if (newSet.has(rowIndex)) newSet.delete(rowIndex);
      else newSet.add(rowIndex);
      return newSet;
    });
  };

  const shortenLink = (url) => {
    if (url.includes('pubmed.ncbi.nlm.nih.gov')) return url.split('/').pop();
    if (url.includes('geo/query/acc.cgi?acc=')) return url.split('=').pop();
    if (url.includes('ftp.ncbi.nlm.nih.gov/geo/series/')) {
      const match = url.match(/GSE\d+\/(matrix|soft|miniml)/);
      return match ? match[0] : url;
    }
    if (url.includes('bioproject/')) return url.split('/').pop();
    if (url.includes('geo2r/?acc=')) return `geo2r/${url.split('=').pop()}`;
    if (url.includes('geo/download/?acc=')) return `download/${url.split('=').pop()}`;
    if (url.includes('ncbi.nlm.nih.gov/Traces/study')) return 'SRA Run Selector';
    return url;
  };

  const theme = {
    bg: isDarkMode ? '#121212' : '#f0f4f8',
    cardBg: isDarkMode ? '#1f1f1f' : '#ffffff',
    text: isDarkMode ? '#ffffff' : '#000000',
    textSecondary: isDarkMode ? '#a0aec0' : '#4a5568',
    primary: isDarkMode ? '#1e90ff' : '#0066cc',
    primaryLight: isDarkMode ? '#63b3ed' : '#3182ce',
    border: isDarkMode ? '#333333' : '#e2e8f0',
    tableHeaderBg: isDarkMode ? '#000000' : '#e2e8f0',
    tableRowEven: isDarkMode ? '#1f1f1f' : '#ffffff',
    tableRowOdd: isDarkMode ? '#2a2a2a' : '#f7fafc',
    tableRowHover: isDarkMode ? '#3a4a5e' : '#edf2f7',
  };

  const containerStyle = {
    fontFamily: 'Inter, Arial, sans-serif',
    background: theme.bg,
    color: theme.text,
    minHeight: '100vh',
    padding: '12px 16px',
    transition: 'all 0.2s ease-in-out',
  };

  const buttonStyle = {
    backgroundColor: theme.primaryLight,
    color: '#ffffff',
    border: 'none',
    padding: '8px 16px',
    borderRadius: '4px',
    cursor: 'pointer',
    boxShadow: '0 2px 4px rgba(0,0,0,0.1)',
  };

  const linkButtonStyle = {
    background: 'none',
    border: 'none',
    color: theme.primaryLight,
    cursor: 'pointer',
    textDecoration: 'underline',
    fontSize: '12px',
  };

  const cellStyle = {
    padding: '9px 10px',
    border: `1px solid ${theme.border}`,
    color: isDarkMode ? '#ffffff' : '#334155',
    maxWidth: '400px',
    overflowWrap: 'break-word',
    verticalAlign: 'top',
    fontSize: '13px',
  };

  const renderValue = (val, colName) => {
    if (val === null || val === undefined || val === '') {
      return <span style={{ color: theme.textSecondary }}>-</span>;
    }
    const strVal = String(val).trim();

    if (colName === 'GSE' && /^GSE\d+$/i.test(strVal)) {
      const code = strVal.toUpperCase();
      return (
        <a href={`https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=${code}`} target="_blank" rel="noopener noreferrer" style={{ color: theme.primary, fontWeight: '600' }}>
          {code}
        </a>
      );
    }

    if (colName === 'PMID') {
      if (!/^\d+$/.test(strVal)) return <span style={{ color: theme.textSecondary }}>-</span>;
      return (
        <a href={`https://pubmed.ncbi.nlm.nih.gov/${strVal}`} target="_blank" rel="noopener noreferrer" style={{ color: theme.primary, fontWeight: '600' }}>
          {strVal}
        </a>
      );
    }

    if (colName === 'BioProject link' && /^PRJ[A-Z0-9]+$/i.test(strVal)) {
      return (
        <a href={`https://www.ncbi.nlm.nih.gov/bioproject/${strVal}`} target="_blank" rel="noopener noreferrer" style={{ color: theme.primary }}>
          {strVal}
        </a>
      );
    }

    if (colName === 'Assay_Type') {
      const { bg, fg } = assayBadgeColors(strVal);
      return (
        <span style={{ display: 'inline-block', padding: '2px 8px', borderRadius: '10px', backgroundColor: bg, color: fg, fontSize: '12px', fontWeight: '600', whiteSpace: 'nowrap' }}>
          {strVal}
        </span>
      );
    }

    if (colName === 'Has_Raw_Data') {
      const yes = strVal === 'Yes';
      return (
        <span
          style={{
            display: 'inline-block',
            padding: '2px 8px',
            borderRadius: '10px',
            backgroundColor: yes ? '#16a34a' : isDarkMode ? '#334155' : '#e2e8f0',
            color: yes ? '#ffffff' : theme.textSecondary,
            fontSize: '12px',
            fontWeight: '600',
          }}
        >
          {strVal}
        </span>
      );
    }

    if (colName === 'Age_Info') {
      const hasNumeric = strVal.startsWith('Yes (');
      return (
        <span style={{ fontWeight: hasNumeric ? '600' : '400', color: hasNumeric ? (isDarkMode ? '#60a5fa' : '#1d4ed8') : 'inherit' }}>
          {strVal}
        </span>
      );
    }

    if (typeof val === 'string' && val.startsWith('http')) {
      return (
        <a href={val} target="_blank" rel="noopener noreferrer" style={{ color: theme.primary }}>
          {shortenLink(val)}
        </a>
      );
    }

    if (colName === 'Citations' || colName === 'Samples') {
      return <span style={{ fontWeight: '600', fontVariantNumeric: 'tabular-nums' }}>{val}</span>;
    }

    return strVal;
  };

  const visibleRows = sortedDataframe.slice(0, showAllRows ? sortedDataframe.length : 25);

  return (
    <div style={containerStyle}>
      {/* Compact Header */}
      <div
        style={{
          backgroundColor: theme.cardBg,
          boxShadow: '0 2px 4px rgba(0, 0, 0, 0.08)',
          padding: '10px 20px',
          maxWidth: '1880px',
          margin: '0 auto 12px auto',
          borderRadius: '8px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '10px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'baseline', gap: '12px' }}>
          <h1 style={{ fontSize: '22px', fontWeight: 'bold', margin: 0 }}>
            <span style={{ color: theme.text }}>Results</span>{' '}
            <span style={{ color: theme.primaryLight }}>Overview</span>
          </h1>
          <span style={{ fontSize: '14px', fontWeight: '600', color: theme.textSecondary }}>
            Total Series Retrieved: {sortedDataframe.length}
          </span>
        </div>

        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <button onClick={handleNewAnalysis} style={{ ...buttonStyle, backgroundColor: '#fbbf24', color: '#1e293b', fontWeight: '600', fontSize: '13px' }}>
            New Analysis
          </button>
          <button onClick={handleExportExcel} disabled={!sortedDataframe.length} style={{ ...buttonStyle, backgroundColor: '#16a34a', fontWeight: '600', fontSize: '13px' }}>
            Export Excel (.xlsx)
          </button>
          <button onClick={handleContinueAnalysis} style={{ ...buttonStyle, backgroundColor: isDarkMode ? '#ff4500' : '#e53935', fontWeight: '600', fontSize: '13px' }}>
            Continue Analysis
          </button>
        </div>
      </div>

      {/* Main Content Card */}
      <div style={{ maxWidth: '1880px', margin: '0 auto', backgroundColor: theme.cardBg, borderRadius: '8px', boxShadow: '0 4px 10px rgba(0, 0, 0, 0.08)', padding: '16px 20px' }}>
        {results.spelling_correction?.applied && (
          <div
            style={{
              backgroundColor: isDarkMode ? '#422006' : '#fef3c7',
              border: '1px solid #f59e0b',
              color: isDarkMode ? '#fde68a' : '#92400e',
              padding: '8px 14px',
              borderRadius: '6px',
              marginBottom: '12px',
              fontSize: '13px',
            }}
          >
            <strong>NCBI eSpell Auto-Correction:</strong> Detected typo in <code>{results.spelling_correction.original}</code> and searched using <code>{results.spelling_correction.corrected}</code> instead.
          </div>
        )}
        {/* Compact Search Summary Strip */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '16px',
            alignItems: 'center',
            backgroundColor: isDarkMode ? '#182230' : '#f8fafc',
            padding: '10px 14px',
            borderRadius: '6px',
            border: `1px solid ${theme.border}`,
            marginBottom: '12px',
            fontSize: '13px',
          }}
        >
          <span><strong>Query:</strong> {searchQuery || 'N/A'}</span>
          <span><strong>Keywords:</strong> {keywords || 'None'}</span>
          <span><strong>MeSH:</strong> {meshTerms || 'None'}</span>
          {filters && filters.organism && <span><strong>Organism:</strong> {filters.organism.join(', ')}</span>}
          {results.file_path && results.file_path !== 'No file generated' && (
            <span style={{ marginLeft: 'auto', color: theme.primary }}>
              <strong>Backend Saved:</strong> <code>{results.file_path}</code>
            </span>
          )}
        </div>

        {/* Objective Metric Sort Toolbar */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: '8px',
            marginBottom: '12px',
            padding: '8px 12px',
            backgroundColor: isDarkMode ? '#182230' : '#f8fafc',
            borderRadius: '6px',
            border: `1px solid ${theme.border}`,
          }}
        >
          <strong style={{ fontSize: '13px', marginRight: '4px' }}>Sort by:</strong>
          {OBJECTIVE_SORT_METRICS.map((m) => {
            const active = sortConfig.key === m.key;
            const arrow = active ? (sortConfig.direction === 'asc' ? '↑' : '↓') : '↕';
            return (
              <button
                key={m.key}
                type="button"
                onClick={() => handleSort(m.key)}
                style={{
                  padding: '5px 10px',
                  borderRadius: '4px',
                  border: `1px solid ${active ? theme.primary : theme.border}`,
                  backgroundColor: active ? theme.primary : theme.cardBg,
                  color: active ? '#ffffff' : theme.text,
                  fontWeight: active ? '600' : '500',
                  fontSize: '12px',
                  cursor: 'pointer',
                }}
              >
                {m.label} {arrow}
              </button>
            );
          })}
        </div>

        {/* Table */}
        <div
          style={{
            overflowX: 'auto',
            maxHeight: '760px',
            scrollbarGutter: 'stable',
            borderRadius: '6px',
            border: `1px solid ${theme.border}`,
          }}
        >
          <table ref={tableRef} style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead style={{ backgroundColor: theme.tableHeaderBg, position: 'sticky', top: 0, zIndex: 10 }}>
              <tr>
                {ORDERED_COLUMNS.map((colName, idx) => {
                  const active = sortConfig.key === colName;
                  const indicator = active ? (sortConfig.direction === 'asc' ? ' ▲' : ' ▼') : ' ⇅';
                  return (
                    <th
                      key={idx}
                      onClick={() => handleSort(colName)}
                      title={`Click to sort by ${colName}`}
                      style={{
                        border: `1px solid ${isDarkMode ? '#475569' : '#cbd5e1'}`,
                        padding: '9px 10px',
                        textAlign: 'left',
                        color: active ? theme.primary : isDarkMode ? '#ffffff' : '#0f172a',
                        whiteSpace: 'nowrap',
                        cursor: 'pointer',
                        userSelect: 'none',
                        fontSize: '13px',
                      }}
                    >
                      {colName}
                      <span className="no-export-btn" style={{ fontSize: '11px', opacity: active ? 1 : 0.45 }}>
                        {indicator}
                      </span>
                    </th>
                  );
                })}
              </tr>
            </thead>

            <tbody>
              {visibleRows.map((row, rowIndex) => {
                const isSummaryExpanded = expandedSummaries.has(rowIndex);
                const isEven = rowIndex % 2 === 0;
                const rowBg =
                  hoveredRow === rowIndex
                    ? theme.tableRowHover
                    : isEven
                    ? theme.tableRowEven
                    : theme.tableRowOdd;

                return (
                  <tr
                    key={row.GSE || rowIndex}
                    style={{ backgroundColor: rowBg, transition: 'background-color 0.15s ease-in-out' }}
                    onMouseEnter={() => setHoveredRow(rowIndex)}
                    onMouseLeave={() => setHoveredRow(null)}
                  >
                    {ORDERED_COLUMNS.map((colName, colIndex) => {
                      const val = row[colName];

                      if (colName === 'Title') {
                        return (
                          <td key={colIndex} style={{ ...cellStyle, fontWeight: '500', color: theme.text, minWidth: '240px' }}>
                            {truncateText(val, 180) || '-'}
                          </td>
                        );
                      }

                      if (colName === 'Summary') {
                        const summaryStr = val ? String(val) : '';
                        const displayText = isSummaryExpanded ? summaryStr : truncateText(summaryStr, 70);
                        return (
                          <td key={colIndex} style={{ ...cellStyle, minWidth: '240px' }}>
                            {displayText || '-'}
                            {summaryStr.length > 70 && (
                              <button
                                type="button"
                                className="no-export-btn"
                                onClick={() => toggleSummaryExpand(rowIndex)}
                                style={{ ...linkButtonStyle, marginLeft: '5px' }}
                              >
                                {isSummaryExpanded ? 'Show Less' : 'Show More'}
                              </button>
                            )}
                          </td>
                        );
                      }

                      return (
                        <td key={colIndex} style={cellStyle}>
                          {renderValue(val, colName)}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Bottom Pagination Toggle */}
        {sortedDataframe.length > 25 && (
          <div style={{ display: 'flex', alignItems: 'center', marginTop: '12px' }}>
            <button
              onClick={() => setShowAllRows(!showAllRows)}
              style={{
                ...buttonStyle,
                backgroundColor: 'transparent',
                border: `1px solid ${theme.primary}`,
                color: theme.primary,
                fontSize: '13px',
              }}
            >
              {showAllRows ? 'Show First 25 Rows' : `Show All ${sortedDataframe.length} Rows`}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export default SearchResultsPage;
