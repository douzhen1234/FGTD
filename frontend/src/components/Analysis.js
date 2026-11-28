import React, { useRef, useEffect, useState, useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import * as XLSX from 'xlsx';
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, Legend, PieChart, Pie, Cell, LineChart, Line } from 'recharts';
import { Network, DataSet } from 'vis-network/standalone';

const FIXED_COL_SET = new Set([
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
  'Vector',
]);

const HEADER_GROUPS = [
  { label: 'Article & Clinical / Omics Metadata', cols: new Set(['PMID', 'Title', 'GSE', 'Assay_Type', 'Has_Raw_Data', 'Age_Info', 'Sample_Groups']) },
  { label: 'Objective Metrics', cols: new Set(['Citations', 'Samples', 'Date']) },
  { label: 'Platform & Study Info', cols: new Set(['GPL', 'Platform', 'Supplementary Files', 'Organisms', 'Study_Type_Extracted', 'Summary']) },
  {
    label: 'Additional Links',
    cols: new Set([
      'Series Matrix Link',
      'SOFT formatted family file(s) Link',
      'MINiML formatted family file(s) Link',
      'BioProject link',
      'Geo2R',
      'Other link and GDV',
      'SRA Run Selector',
    ]),
  },
];

function extractCellText(htmlVal) {
  if (htmlVal === null || htmlVal === undefined) return '';
  const doc = new DOMParser().parseFromString(String(htmlVal), 'text/html');
  doc.querySelectorAll('button, script, style').forEach((el) => el.remove());
  return doc.body.textContent.trim();
}

function parseFlexibleDate(str) {
  if (!str) return null;
  const s = String(str).trim();
  if (!s || s === '-' || s === 'Not found' || s === 'None') return null;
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

const performDownload = (ref, fileName, isCanvas = false, networkInstance = null) => {
  if (!ref.current) return;

  if (isCanvas && networkInstance && networkInstance.current) {
    const canvas = ref.current.querySelector('canvas');
    if (!canvas) return;

    const originalScale = networkInstance.current.getScale();
    const originalPosition = networkInstance.current.getViewPosition();
    networkInstance.current.fit({ animation: false });

    setTimeout(() => {
      try {
        const tempCanvas = document.createElement('canvas');
        tempCanvas.width = canvas.width;
        tempCanvas.height = canvas.height;
        const ctx = tempCanvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, tempCanvas.width, tempCanvas.height);
        ctx.drawImage(canvas, 0, 0);

        const link = document.createElement('a');
        link.download = `${fileName}.png`;
        link.href = tempCanvas.toDataURL('image/png', 1.0);
        link.click();
      } catch (e) {
        console.error('Error downloading map:', e);
        alert('Error saving map image.');
      } finally {
        networkInstance.current.moveTo({
          position: originalPosition,
          scale: originalScale,
          animation: false,
        });
      }
    }, 100);
  } else {
    const svgElement = ref.current.querySelector('svg');
    if (svgElement) {
      const serializer = new XMLSerializer();
      let source = serializer.serializeToString(svgElement);
      if (!source.match(/^<svg[^>]+xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)) {
        source = source.replace(/^<svg/, '<svg xmlns="http://www.w3.org/2000/svg"');
      }
      if (!source.match(/^<svg[^>]+xmlns:xlink="http:\/\/www\.w3\.org\/1999\/xlink"/)) {
        source = source.replace(/^<svg/, '<svg xmlns:xlink="http://www.w3.org/1999/xlink"');
      }
      source = '<?xml version="1.0" standalone="no"?>\r\n' + source;
      const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(source);
      const link = document.createElement('a');
      link.download = `${fileName}.svg`;
      link.href = url;
      link.click();
    }
  }
};

const DownloadMenu = ({ chartRef, fileName, isCanvas, btnStyle, networkInstance }) => {
  const handleSave = () => {
    performDownload(chartRef, fileName, isCanvas, networkInstance);
  };
  return (
    <button onClick={handleSave} style={btnStyle}>
      {isCanvas ? 'Download PNG (Map)' : 'Download SVG (Vector)'}
    </button>
  );
};

const DataVisualization = ({ tableData, isDarkMode }) => {
  const networkRef = useRef(null);
  const barChartRef = useRef(null);
  const pieChartRef = useRef(null);
  const lineChartRef = useRef(null);
  const visNetworkInstance = useRef(null);

  const [selectedPaper, setSelectedPaper] = useState(tableData.length > 0 ? extractCellText(tableData[0].GSE) : null);
  const [mapFilters, setMapFilters] = useState({ high: true, medium: true, low: true, lowest: true });
  const [similarProjectsList, setSimilarProjectsList] = useState([]);
  const [currentMapData, setCurrentMapData] = useState({ nodes: [], edges: [] });

  const relevantColumns = useMemo(
    () => Object.keys(tableData[0] || {}).filter((col) => !FIXED_COL_SET.has(col)),
    [tableData]
  );

  const statistics = useMemo(() => {
    if (!tableData.length) return {};
    const stats = {};
    relevantColumns.forEach((column) => {
      const { sum, count } = tableData.reduce(
        (acc, row) => {
          const text = extractCellText(row[column]);
          const value = isNaN(text) || text === '' ? 0 : Number(text);
          acc.sum += value;
          acc.count += 1;
          return acc;
        },
        { sum: 0, count: 0 }
      );
      stats[column] = { max: sum, avg: count ? sum / count : 0, count };
    });
    return stats;
  }, [tableData, relevantColumns]);

  const calculateSimilarity = React.useCallback((papers, selectedIndex) => {
    if (!papers || !Array.isArray(papers) || selectedIndex < 0 || selectedIndex >= papers.length) return [];

    const tokenSetFor = (paper) => {
      const tokens = new Set();
      relevantColumns.forEach((col) => {
        if (parseInt(extractCellText(paper[col]), 10) === 1) tokens.add(`kw:${col.toLowerCase()}`);
      });
      ['Assay_Type', 'Has_Raw_Data', 'GPL', 'Organisms', 'Study_Type_Extracted', 'Supplementary Files', 'Sample_Groups'].forEach((col) => {
        const txt = extractCellText(paper[col]).toLowerCase();
        if (txt && txt !== '-' && txt !== 'none' && txt !== 'not found') {
          txt.split(/[;,|]+/).forEach((part) => {
            const p = part.trim();
            if (p) tokens.add(`${col}:${p}`);
          });
        }
      });
      const titleWords = extractCellText(paper.Title).toLowerCase().split(/\W+/).filter((w) => w.length > 3);
      titleWords.forEach((w) => tokens.add(`w:${w}`));
      return tokens;
    };

    const baseTokens = tokenSetFor(papers[selectedIndex]);
    return papers.map((p) => {
      const other = tokenSetFor(p);
      if (baseTokens.size === 0 && other.size === 0) return 0;
      let intersection = 0;
      baseTokens.forEach((t) => {
        if (other.has(t)) intersection += 1;
      });
      const union = baseTokens.size + other.size - intersection;
      return union === 0 ? 0 : intersection / union;
    });
  }, [relevantColumns]);

  const extractPMID = (paper) => extractCellText(paper.PMID) || 'No PMID';
  const extractTitle = (paper) => extractCellText(paper.Title) || 'Untitled';
  const extractGSE = (paper) => extractCellText(paper.GSE) || 'No GSE';

  const downloadSimilarProjectsCSV = () => {
    if (similarProjectsList.length === 0) {
      alert('No projects to download. Please adjust your filters or select a different dataset.');
      return;
    }

    const headers = ['GSE', 'PMID', 'Title', 'Match Score', 'GSE URL', 'BioProject URL'];
    const csvRows = [headers.join(',')];
    similarProjectsList.forEach((proj) => {
      csvRows.push(
        [`"${proj.gse}"`, `"${proj.pmid}"`, `"${proj.title.replace(/"/g, '""')}"`, `"${proj.match}"`, `"${proj.gseUrl || 'N/A'}"`, `"${proj.bpUrl || 'N/A'}"`].join(',')
      );
    });

    const blob = new Blob([csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    const safeName = selectedPaper ? selectedPaper.replace(/[^a-z0-9]/gi, '_').substring(0, 30) : 'Map';
    link.download = `Similar_Projects_${safeName}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(link.href);
  };

  const downloadInteractiveHTML = () => {
    if (currentMapData.nodes.length === 0) {
      alert('Map is not ready yet!');
      return;
    }

    const htmlContent = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>FGTD - Interactive Similarity Map</title>
  <script type="text/javascript" src="https://unpkg.com/vis-network/standalone/umd/vis-network.min.js"></script>
  <style>
    body { margin: 0; padding: 0; background-color: ${isDarkMode ? '#222' : '#fff'}; font-family: sans-serif; color: ${isDarkMode ? '#fff' : '#000'}; }
    #mynetwork { width: 100vw; height: 100vh; }
    .header { position: absolute; top: 15px; left: 15px; z-index: 10; background: ${isDarkMode ? 'rgba(0,0,0,0.8)' : 'rgba(255,255,255,0.9)'}; padding: 15px; border-radius: 8px; box-shadow: 0 4px 6px rgba(0,0,0,0.2); border: 1px solid #8a2be2; }
    h3 { margin: 0 0 5px 0; color: #8a2be2; }
    p { margin: 0; font-size: 13px; }
  </style>
</head>
<body>
  <div class="header">
    <h3>FGTD Similarity Map</h3>
    <p>Interactive Offline View. Drag nodes to explore!</p>
  </div>
  <div id="mynetwork"></div>
  <script type="text/javascript">
    var nodes = new vis.DataSet(${JSON.stringify(currentMapData.nodes)});
    var edges = new vis.DataSet(${JSON.stringify(currentMapData.edges)});
    var container = document.getElementById('mynetwork');
    var network = new vis.Network(container, { nodes: nodes, edges: edges }, {
      nodes: { shape: 'dot', font: { size: 14, color: '${isDarkMode ? '#fff' : '#000'}' } },
      edges: { smooth: { type: 'continuous' } },
      layout: { improvedLayout: true },
      physics: { enabled: true, stabilization: { iterations: 200 }, barnesHut: { gravitationalConstant: -3000, springLength: 200 } }
    });
  </script>
</body>
</html>`;

    const blob = new Blob([htmlContent], { type: 'text/html;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    const safeName = selectedPaper ? selectedPaper.replace(/[^a-z0-9]/gi, '_').substring(0, 30) : 'Map';
    link.download = `Interactive_Map_${safeName}.html`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(link.href);
  };

  useEffect(() => {
    if (!networkRef.current || !tableData.length) return;

    let selectedIndex = -1;
    if (selectedPaper) {
      selectedIndex = tableData.findIndex((paper) => extractCellText(paper.GSE) === selectedPaper);
    }
    if (selectedIndex === -1) selectedIndex = 0;

    const rawScores = calculateSimilarity(tableData, selectedIndex);
    const finalScores = rawScores.map((s) => (s >= 0.99 ? 1.0 : s));

    const formatNodeTitle = (paper, cols, score) => {
      const pmid = extractPMID(paper);
      const gse = extractGSE(paper);
      const title = extractTitle(paper);
      const kws = cols.filter((key) => parseInt(extractCellText(paper[key]), 10) === 1).join(', ');
      return `GSE: ${gse} | PMID: ${pmid}\nTitle: ${title}\nMetadata Match: ${(score * 100).toFixed(1)}%\nKeywords: ${kws || 'None'}`;
    };

    const visibleNodes = [];
    const tempEdges = [];
    const projectsList = [];

    tableData.forEach((paper, index) => {
      const score = finalScores[index] || 0;
      const isMain = index === selectedIndex;

      let bgColor = '#1f77b4';
      let category = 'lowest';
      if (score >= 0.75) {
        bgColor = '#808080';
        category = 'high';
      } else if (score >= 0.5) {
        bgColor = '#FFD700';
        category = 'medium';
      } else if (score >= 0.3) {
        bgColor = '#2ca02c';
        category = 'low';
      }

      if (!isMain && !mapFilters[category]) return;

      visibleNodes.push({
        id: index,
        label: isMain ? 'MAIN' : extractGSE(paper),
        title: formatNodeTitle(paper, relevantColumns, isMain ? 1.0 : score),
        color: { background: isMain ? '#ff4136' : bgColor, border: isMain ? '#ff1100' : '#2B7CE9' },
        x: isMain ? 0 : Math.cos((index / tableData.length) * 2 * Math.PI) * (score > 0.5 ? 150 : score > 0.3 ? 250 : 400),
        y: isMain ? 0 : Math.sin((index / tableData.length) * 2 * Math.PI) * (score > 0.5 ? 150 : score > 0.3 ? 250 : 400),
        size: isMain ? 30 : 15 + score * 15,
      });

      if (!isMain && score >= 0.25) {
        tempEdges.push({
          id: index,
          from: selectedIndex,
          to: index,
          value: score,
          color: score >= 0.75 ? '#808080' : score >= 0.5 ? '#FFD700' : '#2ca02c',
          width: 1 + score * 4,
        });

        const gseText = extractGSE(paper);
        const gseMatch = gseText.match(/GSE\d+/i);
        const gseUrl = gseMatch ? `https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=${gseMatch[0]}` : null;

        let bpUrl = null;
        const bpContent = String(paper['BioProject link'] || '');
        const bpParsedDoc = new DOMParser().parseFromString(bpContent, 'text/html');
        const bpLinkTag = bpParsedDoc.querySelector('a');
        if (bpLinkTag && bpLinkTag.href) {
          bpUrl = bpLinkTag.href;
        } else {
          const bpText = bpParsedDoc.body.textContent.trim();
          if (/^PRJ/i.test(bpText)) bpUrl = `https://www.ncbi.nlm.nih.gov/bioproject/${bpText}`;
          else if (bpText.startsWith('http')) bpUrl = bpText;
        }

        projectsList.push({
          pmid: extractPMID(paper),
          title: extractTitle(paper),
          gse: gseText,
          gseUrl,
          bpUrl,
          match: (score * 100).toFixed(1) + '%',
          color: bgColor,
        });
      }
    });

    const nodes = new DataSet(visibleNodes);
    const edges = tempEdges;
    setCurrentMapData({ nodes: visibleNodes, edges: tempEdges });
    setSimilarProjectsList(projectsList.sort((a, b) => parseFloat(b.match) - parseFloat(a.match)));

    if (visNetworkInstance.current) {
      visNetworkInstance.current.destroy();
    }

    visNetworkInstance.current = new Network(
      networkRef.current,
      { nodes, edges },
      {
        nodes: { shape: 'dot', font: { size: 12, color: isDarkMode ? '#fff' : '#000' } },
        edges: { smooth: { type: 'continuous' } },
        layout: { improvedLayout: true },
        physics: {
          enabled: true,
          stabilization: { iterations: 200 },
          barnesHut: { gravitationalConstant: -3000, springLength: 200 },
        },
      }
    );
  }, [tableData, selectedPaper, isDarkMode, mapFilters, relevantColumns, calculateSimilarity]);

  const COLORS = ['#1f77b4', '#ff7f0e', '#2ca02c', '#d62728', '#9467bd', '#8c564b', '#e377c2', '#7f7f7f', '#bcbd22', '#17becf'];
  const chartData = Object.entries(statistics).map(([key, value]) => ({ name: key, max: value.max, avg: value.avg }));
  const filteredPieData = Object.entries(statistics)
    .map(([name, value]) => ({ name, value: value.max }))
    .filter(({ value }) => value !== 0);

  const CustomTooltip = ({ active, payload }) => {
    if (active && payload && payload.length) {
      return (
        <div
          style={{
            backgroundColor: isDarkMode ? '#333' : 'white',
            padding: '8px',
            border: '1px solid #ccc',
            borderRadius: '4px',
            color: isDarkMode ? '#fff' : '#000',
          }}
        >
          <p style={{ fontWeight: 500 }}>{payload[0].name}</p>
          <p>Count: {payload[0].value.toFixed(2)}</p>
        </div>
      );
    }
    return null;
  };

  const btnStyle = {
    backgroundColor: '#4caf50',
    color: 'white',
    border: 'none',
    padding: '5px 10px',
    borderRadius: '4px',
    cursor: 'pointer',
    fontSize: '12px',
  };
  const headerStyle = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', backgroundColor: '#2365a9', padding: '1.5rem' }}>
      <div style={{ padding: '1.5rem', border: `1px solid ${isDarkMode ? '#333' : '#e5e7eb'}`, borderRadius: '0.5rem', backgroundColor: isDarkMode ? '#000' : '#fff' }}>
        <h2 style={{ fontSize: '24px', fontWeight: '600', color: isDarkMode ? '#fff' : '#4a5568', marginBottom: '16px' }}>
          Statistical Analysis
        </h2>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem' }}>
          {Object.entries(statistics).map(([column, stats]) => (
            <div
              key={column}
              style={{
                padding: '1rem',
                border: `1px solid ${isDarkMode ? '#333' : '#e5e7eb'}`,
                borderRadius: '0.375rem',
                minWidth: '200px',
                backgroundColor: isDarkMode ? '#333' : '#fff',
                color: isDarkMode ? '#fff' : '#000',
              }}
            >
              <h3 style={{ fontWeight: 500 }}>{column}</h3>
              <p>Total Hits: {stats.max.toFixed(0)}</p>
              <p>Avg: {stats.avg.toFixed(2)}</p>
            </div>
          ))}
        </div>
      </div>

      {chartData.length > 0 && (
        <div style={{ padding: '1.5rem', border: `1px solid ${isDarkMode ? '#333' : '#e5e7eb'}`, borderRadius: '0.5rem', backgroundColor: isDarkMode ? '#000' : '#fff' }}>
          <div style={headerStyle}>
            <h2 style={{ fontSize: '1.5rem', fontWeight: 600, color: isDarkMode ? '#fff' : '#000' }}>Distribution Analysis</h2>
            <DownloadMenu chartRef={barChartRef} fileName="Distribution_Analysis" btnStyle={btnStyle} isDarkMode={isDarkMode} />
          </div>
          <div style={{ height: '400px' }} ref={barChartRef}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData}>
                <XAxis dataKey="name" stroke={isDarkMode ? '#fff' : '#000'} />
                <YAxis stroke={isDarkMode ? '#fff' : '#000'} />
                <Tooltip />
                <Legend />
                <Bar dataKey="max" fill="#8884d8" name="Total Hits" />
                <Bar dataKey="avg" fill="#82ca9d" name="Average" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      <div style={{ padding: '1.5rem', border: `1px solid ${isDarkMode ? '#333' : '#e5e7eb'}`, borderRadius: '0.5rem', backgroundColor: isDarkMode ? '#333' : 'white' }}>
        <div style={headerStyle}>
          <h2 style={{ fontSize: '1.5rem', fontWeight: 600, margin: 0, color: isDarkMode ? '#ffffff' : '#000000' }}>
            Metadata Similarity Map
          </h2>
          <div style={{ display: 'flex', gap: '10px' }}>
            <button
              onClick={downloadInteractiveHTML}
              style={{ padding: '5px 10px', backgroundColor: '#8a2be2', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '12px', fontWeight: 'bold' }}
            >
              Download HTML Map
            </button>
            <DownloadMenu
              chartRef={networkRef}
              fileName="Similarity_Map"
              isCanvas={true}
              btnStyle={{ backgroundColor: isDarkMode ? '#1e90ff' : '#0066cc', color: 'white', border: 'none', padding: '5px 10px', borderRadius: '4px', cursor: 'pointer', fontSize: '12px', fontWeight: 'bold' }}
              networkInstance={visNetworkInstance}
            />
          </div>
        </div>

        <div style={{ marginBottom: '1rem', marginTop: '1rem' }}>
          <label htmlFor="paper-select" style={{ marginRight: '0.5rem', color: isDarkMode ? '#ffffff' : '#000000' }}>
            Select a dataset:
          </label>
          <select
            id="paper-select"
            value={selectedPaper || ''}
            onChange={(e) => setSelectedPaper(e.target.value)}
            style={{
              padding: '0.5rem',
              color: isDarkMode ? '#ffffff' : '#000000',
              backgroundColor: isDarkMode ? '#222222' : '#ffffff',
              borderRadius: '4px',
              maxWidth: '90%',
              border: `1px solid ${isDarkMode ? '#ffffff' : '#000000'}`,
            }}
          >
            <option value="">-- Select --</option>
            {tableData.map((paper, index) => (
              <option key={index} value={extractGSE(paper)}>
                {index + 1} - {extractGSE(paper)} - {extractTitle(paper).slice(0, 120)}
              </option>
            ))}
          </select>
        </div>

        <div style={{ height: '600px' }} ref={networkRef} />

        <div style={{ marginTop: '20px', display: 'flex', gap: '20px', flexWrap: 'wrap' }}>
          <div style={{ flex: '1', minWidth: '300px', padding: '15px', backgroundColor: isDarkMode ? '#222' : '#f9f9f9', border: `1px solid ${isDarkMode ? '#444' : '#ccc'}`, borderRadius: '8px' }}>
            <h4 style={{ margin: '0 0 15px 0', color: isDarkMode ? '#fff' : '#000' }}>Filter Network Nodes</h4>
            <label style={{ display: 'flex', alignItems: 'center', marginBottom: '8px', cursor: 'pointer' }}>
              <input type="checkbox" checked={mapFilters.high} onChange={(e) => setMapFilters((prev) => ({ ...prev, high: e.target.checked }))} />
              <span style={{ marginLeft: '8px', padding: '2px 8px', backgroundColor: '#808080', color: '#fff', borderRadius: '4px' }}>Grey (High &ge; 75%)</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', marginBottom: '8px', cursor: 'pointer' }}>
              <input type="checkbox" checked={mapFilters.medium} onChange={(e) => setMapFilters((prev) => ({ ...prev, medium: e.target.checked }))} />
              <span style={{ marginLeft: '8px', padding: '2px 8px', backgroundColor: '#FFD700', color: '#000', borderRadius: '4px' }}>Gold (Medium &ge; 50%)</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', marginBottom: '8px', cursor: 'pointer' }}>
              <input type="checkbox" checked={mapFilters.low} onChange={(e) => setMapFilters((prev) => ({ ...prev, low: e.target.checked }))} />
              <span style={{ marginLeft: '8px', padding: '2px 8px', backgroundColor: '#2ca02c', color: '#fff', borderRadius: '4px' }}>Green (Low &ge; 30%)</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', cursor: 'pointer' }}>
              <input type="checkbox" checked={mapFilters.lowest} onChange={(e) => setMapFilters((prev) => ({ ...prev, lowest: e.target.checked }))} />
              <span style={{ marginLeft: '8px', padding: '2px 8px', backgroundColor: '#1f77b4', color: '#fff', borderRadius: '4px' }}>Blue (Lowest &lt; 30%)</span>
            </label>
          </div>
          <div style={{ flex: '2', minWidth: '300px', padding: '15px', backgroundColor: isDarkMode ? '#222' : '#f9f9f9', border: `1px solid ${isDarkMode ? '#444' : '#ccc'}`, borderRadius: '8px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '15px', flexWrap: 'wrap', gap: '10px' }}>
              <h4 style={{ margin: 0, color: isDarkMode ? '#fff' : '#000' }}>Similar NCBI Project IDs</h4>
              <div style={{ display: 'flex', gap: '10px' }}>
                <button
                  onClick={() => {
                    const textList = similarProjectsList.map((p) => `${p.gse} | ${p.pmid} | ${p.title} (Match: ${p.match})`).join('\n');
                    navigator.clipboard.writeText(textList);
                    alert('List copied to clipboard!');
                  }}
                  style={{ padding: '5px 10px', backgroundColor: isDarkMode ? '#1e90ff' : '#0066cc', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '12px', fontWeight: 'bold' }}
                >
                  Copy List
                </button>
                <button
                  onClick={downloadSimilarProjectsCSV}
                  style={{ padding: '5px 10px', backgroundColor: '#4caf50', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '12px', fontWeight: 'bold' }}
                >
                  ↓ Download Table
                </button>
              </div>
            </div>
            <div style={{ maxHeight: '120px', overflowY: 'auto', border: `1px solid ${isDarkMode ? '#555' : '#ddd'}`, padding: '10px', borderRadius: '4px', backgroundColor: isDarkMode ? '#111' : '#fff' }}>
              {similarProjectsList.length > 0 ? (
                similarProjectsList.map((proj, idx) => (
                  <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 0', borderBottom: `1px solid ${isDarkMode ? '#333' : '#eee'}` }}>
                    <span style={{ fontSize: '13px', color: isDarkMode ? '#fff' : '#000', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      {proj.gseUrl ? (
                        <a href={proj.gseUrl} target="_blank" rel="noopener noreferrer" style={{ color: '#0066cc', fontWeight: 'bold', textDecoration: 'none' }}>
                          {proj.gse}
                        </a>
                      ) : (
                        <strong>{proj.gse}</strong>
                      )}
                      <span>|</span>
                      <span>{proj.title.slice(0, 70)}</span>
                    </span>
                    <span style={{ fontSize: '12px', fontWeight: 'bold', color: proj.color }}>{proj.match}</span>
                  </div>
                ))
              ) : (
                <span style={{ fontSize: '13px', fontStyle: 'italic', color: '#888' }}>No connected projects visible.</span>
              )}
            </div>
          </div>
        </div>
      </div>

      {filteredPieData.length > 0 && (
        <div style={{ padding: '1.5rem', border: `1px solid ${isDarkMode ? '#333' : '#e5e7eb'}`, borderRadius: '0.5rem', backgroundColor: isDarkMode ? '#333' : 'white' }}>
          <div style={headerStyle}>
            <h2 style={{ fontSize: '1.5rem', fontWeight: 600, color: isDarkMode ? '#fff' : '#000' }}>Keyword Distribution</h2>
            <DownloadMenu chartRef={pieChartRef} fileName="Keyword_Distribution" btnStyle={btnStyle} isDarkMode={isDarkMode} />
          </div>
          <div style={{ height: '400px' }} ref={pieChartRef}>
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie data={filteredPieData} dataKey="value" nameKey="name" cx="50%" cy="50%" outerRadius={120} label={({ name }) => name} labelLine={true}>
                  {filteredPieData.map((entry, index) => (
                    <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip content={<CustomTooltip />} />
                <Legend />
              </PieChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      {relevantColumns.length > 0 && (
        <div style={{ padding: '1.5rem', border: `1px solid ${isDarkMode ? '#333' : '#e5e7eb'}`, borderRadius: '0.5rem', backgroundColor: isDarkMode ? '#333' : 'white' }}>
          <div style={headerStyle}>
            <h2 style={{ fontSize: '1.5rem', fontWeight: 600, color: isDarkMode ? '#fff' : '#000' }}>Keyword Trend</h2>
            <DownloadMenu chartRef={lineChartRef} fileName="Keyword_Trend" btnStyle={btnStyle} isDarkMode={isDarkMode} />
          </div>
          <div style={{ height: '400px' }} ref={lineChartRef}>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart
                data={(() => {
                  const datedRows = tableData
                    .map((row) => ({ row, ts: parseFlexibleDate(extractCellText(row.Date)) }))
                    .filter((item) => item.ts !== null)
                    .sort((a, b) => a.ts - b.ts);
                  const cumulativeCounts = {};
                  return datedRows.map(({ row }, index) => {
                    const currentRow = { period: extractCellText(row.Date) };
                    relevantColumns.forEach((keyword) => {
                      const k = keyword.trim().toLowerCase();
                      const v = parseInt(extractCellText(row[keyword]), 10) || 0;
                      cumulativeCounts[k] = index === 0 ? v : (cumulativeCounts[k] || 0) + v;
                      currentRow[k] = cumulativeCounts[k];
                    });
                    return currentRow;
                  });
                })()}
                margin={{ top: 10, right: 30, left: 10, bottom: 30 }}
              >
                <XAxis dataKey="period" stroke={isDarkMode ? '#fff' : '#000'} angle={-45} textAnchor="end" height={70} />
                <YAxis stroke={isDarkMode ? '#fff' : '#000'} />
                <Tooltip contentStyle={{ backgroundColor: isDarkMode ? '#333' : 'white', color: isDarkMode ? '#fff' : '#000' }} />
                <Legend />
                {relevantColumns.map((keyword, index) => (
                  <Line key={keyword} type="monotone" dataKey={keyword.trim().toLowerCase()} stroke={COLORS[index % COLORS.length]} name={keyword} dot={false} strokeWidth={2} />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}
    </div>
  );
};

function Analysis() {
  const location = useLocation();
  const navigate = useNavigate();
  const { tableHTML, isDarkMode } = location.state || {};

  const getColumnLetter = (index) => {
    let letter = '';
    let temp = index;
    while (temp >= 0) {
      letter = String.fromCharCode((temp % 26) + 65) + letter;
      temp = Math.floor(temp / 26) - 1;
    }
    return letter;
  };

  const parseTableHTML = (html) => {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const rows = Array.from(doc.querySelectorAll('tbody tr'));
    const headers = Array.from(doc.querySelectorAll('thead th')).map((th) => th.textContent.replace(/[▲▼⇅↕]/g, '').trim());
    return rows.map((row) => {
      const cells = Array.from(row.cells);
      const rowData = {};
      cells.forEach((cell, i) => {
        if (headers[i]) {
          rowData[headers[i]] = cell.innerHTML.trim();
        }
      });
      return rowData;
    });
  };

  const initialTableData = useMemo(() => (tableHTML ? parseTableHTML(tableHTML) : []), [tableHTML]);
  const visibleColumns = useMemo(() => Object.keys(initialTableData[0] || {}).filter((c) => c !== 'Vector'), [initialTableData]);

  const [tableData, setTableData] = useState(initialTableData);
  const [filters, setFilters] = useState({});
  const [openFilter, setOpenFilter] = useState(null);
  const [expandedSummaries, setExpandedSummaries] = useState(new Set());
  const [sortConfig, setSortConfig] = useState({ key: null, direction: 'ascending' });
  const [filterSearchTerm, setFilterSearchTerm] = useState('');
  const [showStatistics, setShowStatistics] = useState(false);

  const groupedHeaderSpans = useMemo(() => {
    const spans = [];
    let currentGroup = null;
    visibleColumns.forEach((col) => {
      const found = HEADER_GROUPS.find((g) => g.cols.has(col));
      const label = found ? found.label : 'Keywords & MeSH Terms';
      if (currentGroup && currentGroup.label === label) {
        currentGroup.span += 1;
      } else {
        currentGroup = { label, span: 1 };
        spans.push(currentGroup);
      }
    });
    return spans;
  }, [visibleColumns]);

  const handleSort = (columnKey) => {
    let direction = 'ascending';
    if (sortConfig.key === columnKey && sortConfig.direction === 'ascending') {
      direction = 'descending';
    } else if (sortConfig.key !== columnKey && (columnKey === 'Citations' || columnKey === 'Samples' || columnKey === 'Date' || columnKey === 'Has_Raw_Data')) {
      direction = 'descending';
    }
    setSortConfig({ key: columnKey, direction });
  };

  const sortedData = React.useMemo(() => {
    if (!sortConfig.key) return tableData;
    const dir = sortConfig.direction === 'ascending' ? 1 : -1;
    const key = sortConfig.key;
    return [...tableData].sort((a, b) => {
      const aValue = extractCellText(a[key]);
      const bValue = extractCellText(b[key]);

      if (key === 'Citations' || key === 'Samples') {
        const aNum = Number(aValue);
        const bNum = Number(bValue);
        if (!Number.isNaN(aNum) && !Number.isNaN(bNum)) return (aNum - bNum) * dir;
      }

      if (key === 'Date') {
        const aTs = parseFlexibleDate(aValue);
        const bTs = parseFlexibleDate(bValue);
        if (aTs === null && bTs === null) return 0;
        if (aTs === null) return 1;
        if (bTs === null) return -1;
        return (aTs - bTs) * dir;
      }

      if (aValue !== '' && bValue !== '' && !Number.isNaN(Number(aValue)) && !Number.isNaN(Number(bValue))) {
        return (Number(aValue) - Number(bValue)) * dir;
      }
      return aValue.localeCompare(bValue, undefined, { numeric: true, sensitivity: 'base' }) * dir;
    });
  }, [tableData, sortConfig]);

  const getCleanValuesForColumn = (columnName) => {
    const uniqueValues = new Set();
    tableData.forEach((row) => {
      uniqueValues.add(extractCellText(row[columnName]));
    });
    return Array.from(uniqueValues).sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
  };

  const getFilteredUniqueValues = (columnName, searchTerm) => {
    const uniqueValues = getCleanValuesForColumn(columnName);
    if (!searchTerm) return uniqueValues;
    return uniqueValues.filter((value) => value.toLowerCase().includes(searchTerm.toLowerCase()));
  };

  const updateFilter = (columnName, value, checked) => {
    setFilters((prev) =>
      checked
        ? { ...prev, [columnName]: [...(prev[columnName] || []), value] }
        : { ...prev, [columnName]: (prev[columnName] || []).filter((v) => v !== value) }
    );
  };

  const applyFilters = () => {
    const filteredData = initialTableData.filter((row) =>
      Object.keys(filters).every((col) => {
        const filterValues = filters[col];
        if (!filterValues || !filterValues.length) return true;
        return filterValues.includes(extractCellText(row[col]));
      })
    );
    setTableData(filteredData);
    setOpenFilter(null);
  };

  const resetFilters = () => {
    setFilters({});
    setTableData(initialTableData);
  };

  const toggleSummaryExpand = (rowIndex) => {
    setExpandedSummaries((prev) => {
      const newSet = new Set(prev);
      if (newSet.has(rowIndex)) newSet.delete(rowIndex);
      else newSet.add(rowIndex);
      return newSet;
    });
  };

  const toggleAllSummaries = () => {
    if (expandedSummaries.size === sortedData.length) setExpandedSummaries(new Set());
    else setExpandedSummaries(new Set(sortedData.map((_, i) => i)));
  };

  const exportToExcel = () => {
    const headers = visibleColumns;
    const wsData = [headers];
    sortedData.forEach((row) => {
      const rowData = headers.map((header) => {
        const doc = new DOMParser().parseFromString(String(row[header] || ''), 'text/html');
        doc.querySelectorAll('button, script, style').forEach((el) => el.remove());
        const plainText = doc.body.textContent.trim();

        if (header === 'Citations' || header === 'Samples') {
          const n = Number(plainText);
          return Number.isNaN(n) ? 0 : n;
        }

        const cleanText = plainText === '-' ? '' : plainText;
        const links = doc.querySelectorAll('a');
        if (links.length > 0 && links[0].getAttribute('href') && cleanText) {
          const href = links[0].getAttribute('href').trim();
          return { t: 's', v: cleanText, l: { Target: href } };
        }
        return cleanText;
      });
      wsData.push(rowData);
    });

    const ws = XLSX.utils.aoa_to_sheet(wsData);
    if (ws['!ref']) {
      ws['!autofilter'] = { ref: ws['!ref'] };
    }
    ws['!cols'] = headers.map((col) => {
      if (col === 'Title' || col === 'Summary' || col === 'Platform') return { wch: 42 };
      if (col === 'Sample_Groups' || col === 'Age_Info') return { wch: 32 };
      if (col === 'Citations' || col === 'Samples' || col === 'Date' || col === 'PMID' || col === 'GSE') return { wch: 14 };
      return { wch: 20 };
    });
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Filtered Data');
    XLSX.writeFile(wb, 'filtered_table.xlsx');
  };

  const exportToCSV = () => {
    const headers = visibleColumns;
    const csvContent = [
      headers.join(','),
      ...sortedData.map((row) =>
        headers.map((header) => `"${extractCellText(row[header]).replace(/"/g, '""')}"`).join(',')
      ),
    ].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'filtered_table.csv';
    link.click();
    URL.revokeObjectURL(link.href);
  };

  if (!tableHTML) return <div style={{ padding: '24px' }}>No table available.</div>;

  return (
    <div style={{ backgroundColor: isDarkMode ? '#121212' : '#ffffff', color: isDarkMode ? '#ffffff' : '#000000', padding: '16px 20px', minHeight: '100vh' }}>
      <h1 style={{ fontSize: '22px', fontWeight: '600', color: '#4a5568', marginBottom: '12px' }}>
        <span style={{ color: isDarkMode ? '#ffffff' : '#000000' }}>Analysis</span>{' '}
        <span style={{ color: '#3182ce' }}>Tools</span>
      </h1>
      <button
        onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
        style={{
          position: 'fixed',
          bottom: '20px',
          right: '20px',
          width: '44px',
          height: '44px',
          borderRadius: '50%',
          backgroundColor: '#3182ce',
          border: 'none',
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          boxShadow: '0 4px 6px rgba(0, 0, 0, 0.1)',
        }}
      >
        <span style={{ color: isDarkMode ? '#000000' : '#ffffff', fontSize: '20px' }}>↑</span>
      </button>

      <div style={{ overflowX: 'auto', overflowY: 'scroll', maxHeight: '78vh', marginTop: '12px' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead style={{ position: 'sticky', top: 0, zIndex: 15, backgroundColor: isDarkMode ? '#333' : '#f5f5f5' }}>
            <tr>
              <th rowSpan="3" style={{ position: 'sticky', left: 0, top: 0, zIndex: 20, width: '40px', textAlign: 'center', background: isDarkMode ? '#1e90ff' : '#0066cc', border: '1px solid #ccc', color: '#ffffff', fontSize: '14px' }}>
                #
              </th>
              {visibleColumns.map((columnName, colIndex) => (
                <th key={`letter-${colIndex}`} style={{ textAlign: 'center', background: isDarkMode ? '#1e90ff' : '#0066cc', color: '#ffffff', border: '1px solid #ccc', padding: '5px', fontSize: '15px', fontWeight: 'bold' }}>
                  {getColumnLetter(colIndex)}
                </th>
              ))}
            </tr>

            <tr>
              {groupedHeaderSpans.map((grp, idx) => (
                <th key={idx} colSpan={grp.span} style={{ textAlign: 'center', background: isDarkMode ? '#333' : '#f5f5f5', border: '1px solid #ccc', padding: '6px', fontSize: '13px' }}>
                  {grp.label}
                </th>
              ))}
            </tr>

            <tr>
              {visibleColumns.map((columnName) => (
                <th key={columnName} style={{ padding: '8px', cursor: 'default', border: '1px solid black', background: isDarkMode ? '#333' : '#f5f5f5', position: 'relative', fontSize: '13px' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', width: '100%' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <span>{columnName}</span>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setOpenFilter((prevOpen) => (prevOpen === columnName ? null : columnName));
                          setFilterSearchTerm('');
                        }}
                        title="Filter values"
                        style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: '12px', padding: '0' }}
                      >
                        ▼
                      </button>
                    </div>

                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSort(columnName);
                      }}
                      title={`Order by ${columnName}`}
                      style={{
                        backgroundColor: isDarkMode ? '#1e90ff' : '#0066cc',
                        color: '#fff',
                        border: 'none',
                        borderRadius: '4px',
                        padding: '3px 8px',
                        marginTop: '6px',
                        cursor: 'pointer',
                        fontSize: '11px',
                        fontWeight: 'bold',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '4px',
                      }}
                    >
                      Order {sortConfig.key === columnName ? (sortConfig.direction === 'ascending' ? '↑' : '↓') : '↕'}
                    </button>
                  </div>
                  {columnName === 'Summary' && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleAllSummaries();
                      }}
                      style={{ backgroundColor: '#1e90ff', color: '#ffffff', padding: '4px 8px', border: 'none', borderRadius: '4px', cursor: 'pointer', marginTop: '6px', fontSize: '10px', width: '100%', maxWidth: '100px' }}
                    >
                      {expandedSummaries.size === sortedData.length ? 'Reduce All' : 'Show All'}
                    </button>
                  )}
                  {openFilter === columnName && (
                    <div style={{ position: 'absolute', top: '100%', left: 0, display: 'flex', gap: '10px', zIndex: 30 }} onClick={(e) => e.stopPropagation()}>
                      <div style={{ background: isDarkMode ? '#333' : '#fff', color: isDarkMode ? '#fff' : '#000', boxShadow: '0 4px 6px rgba(0, 0, 0, 0.1)', padding: '10px', border: `1px solid ${isDarkMode ? '#555' : '#ccc'}`, borderRadius: '4px', display: 'flex', flexDirection: 'column', minWidth: '220px' }}>
                        <input
                          type="text"
                          placeholder="Search..."
                          value={filterSearchTerm}
                          onChange={(e) => {
                            e.stopPropagation();
                            setFilterSearchTerm(e.target.value);
                          }}
                          style={{ padding: '5px', marginBottom: '10px', borderRadius: '4px', border: `1px solid ${isDarkMode ? '#555' : '#ccc'}`, background: isDarkMode ? '#444' : '#fff', color: isDarkMode ? '#fff' : '#000' }}
                        />
                        <div style={{ maxHeight: '200px', overflowY: 'scroll', paddingBottom: '10px', borderBottom: `1px solid ${isDarkMode ? '#555' : '#ccc'}` }}>
                          {getFilteredUniqueValues(columnName, filterSearchTerm).map((value) => (
                            <div
                              key={value}
                              style={{ display: 'flex', alignItems: 'center', cursor: 'pointer' }}
                              onClick={(e) => {
                                e.stopPropagation();
                                updateFilter(columnName, value, !(filters[columnName]?.includes(value) || false));
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={!!filters[columnName]?.includes(value)}
                                onChange={(e) => {
                                  e.stopPropagation();
                                  updateFilter(columnName, value, e.target.checked);
                                }}
                              />
                              <span style={{ marginLeft: '10px', textAlign: 'left', fontWeight: 'normal', fontSize: '12px' }}>{value || '(empty)'}</span>
                            </div>
                          ))}
                        </div>
                        <div style={{ padding: '5px', display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '8px' }}>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              applyFilters();
                            }}
                            style={{ backgroundColor: isDarkMode ? '#1e90ff' : '#0066cc', color: '#ffffff', fontSize: '12px', padding: '5px 15px', border: 'none', borderRadius: '4px', cursor: 'pointer' }}
                          >
                            Apply
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              const filteredValues = getFilteredUniqueValues(columnName, filterSearchTerm);
                              const areAllSelected = filteredValues.every((value) => filters[columnName]?.includes(value));
                              if (areAllSelected) {
                                setFilters((prev) => ({
                                  ...prev,
                                  [columnName]: prev[columnName]?.filter((value) => !filteredValues.includes(value)) || [],
                                }));
                              } else {
                                setFilters((prev) => ({
                                  ...prev,
                                  [columnName]: [...new Set([...(prev[columnName] || []), ...filteredValues])],
                                }));
                              }
                            }}
                            style={{ backgroundColor: '#4caf50', color: '#ffffff', padding: '5px 10px', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '12px' }}
                          >
                            Toggle All
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sortedData.map((row, rowIndex) => (
              <tr key={rowIndex}>
                <td style={{ position: 'sticky', left: 0, zIndex: 5, background: isDarkMode ? '#1e90ff' : '#0066cc', border: '1px solid #ccc', textAlign: 'center', fontWeight: 'bold', color: '#ffffff', fontSize: '15px' }}>
                  {rowIndex + 1}
                </td>
                {visibleColumns.map((columnName, cellIndex) => {
                  const cellContent = String(row[columnName] || '');
                  if (columnName === 'Summary') {
                    const cleanSummary = cellContent.replace(/<button.*?<\/button>/g, '').trim() || '-';
                    const isExpanded = expandedSummaries.has(rowIndex);
                    return (
                      <td key={cellIndex} style={{ padding: '8px 10px', border: '1px solid #ccc', fontSize: '13px' }}>
                        <div>
                          <span dangerouslySetInnerHTML={{ __html: isExpanded || cleanSummary.length <= 100 ? cleanSummary : `${cleanSummary.slice(0, 100)}...` }} />
                          {cleanSummary.length > 100 && (
                            <button
                              onClick={() => toggleSummaryExpand(rowIndex)}
                              style={{ marginLeft: '10px', backgroundColor: isDarkMode ? '#1e90ff' : '#0066cc', color: '#ffffff', padding: '4px 8px', border: 'none', borderRadius: '4px', cursor: 'pointer' }}
                            >
                              {isExpanded ? 'Show Less' : 'Show More'}
                            </button>
                          )}
                        </div>
                      </td>
                    );
                  }
                  return <td key={cellIndex} style={{ padding: '8px 10px', border: '1px solid #ccc', fontSize: '13px' }} dangerouslySetInnerHTML={{ __html: cellContent }} />;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div style={{ textAlign: 'center', marginTop: '16px', marginBottom: '16px', display: 'flex', gap: '10px', justifyContent: 'center' }}>
        <button onClick={() => navigate('/')} style={{ backgroundColor: isDarkMode ? '#1e90ff' : '#0066cc', color: '#ffffff', padding: '9px 18px', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>
          New Analysis
        </button>
        <button onClick={resetFilters} style={{ backgroundColor: '#4caf50', color: '#ffffff', padding: '9px 18px', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>
          Reset Filters
        </button>
        <button onClick={exportToExcel} style={{ backgroundColor: '#ffc107', color: '#000000', padding: '9px 18px', border: 'none', borderRadius: '4px', cursor: 'pointer', fontWeight: 'bold' }}>
          Download Filtered Table (Excel)
        </button>
        <button onClick={exportToCSV} style={{ backgroundColor: '#7b68ee', color: '#ffffff', padding: '9px 18px', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>
          Download Filtered Table (CSV)
        </button>
        <button onClick={() => setShowStatistics(!showStatistics)} style={{ backgroundColor: '#ff7f50', color: '#ffffff', padding: '9px 18px', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>
          Statistics &amp; Charts
        </button>
      </div>
      {showStatistics && <DataVisualization tableData={sortedData} isDarkMode={isDarkMode} />}
    </div>
  );
}

export default Analysis;
