import React, { useState, useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import axios from 'axios';

const ProcessingPage = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const { totalPages, isDarkMode, requestData } = location.state || { totalPages: 1, isDarkMode: false };
  const [progress, setProgress] = useState(5);
  const [showTerminal, setShowTerminal] = useState(true);
  const [logs, setLogs] = useState([]);
  const [apiError, setApiError] = useState(null);
  const lastLogRef = useRef(null);
  const hasFiredRef = useRef(false);

  useEffect(() => {
    if (!requestData) return;
    if (hasFiredRef.current) return;
    hasFiredRef.current = true;

    const runSearch = async () => {
      try {
        const response = await axios.post('http://localhost:5000/api/search', requestData);
        setProgress(100);
        navigate('/results', {
          state: {
            results: response.data,
            searchQuery: requestData.raw_query || requestData.query,
            keywords: requestData.keywords,
            meshTerms: requestData.m_s,
            isDarkMode,
            mode: requestData.mode,
            filters: requestData.filters,
          },
        });
      } catch (err) {
        const msg = err.response?.data?.message || err.message || 'Unknown error';
        setApiError(`Search failed: ${msg}`);
        setProgress(0);
      }
    };

    runSearch();
  }, [requestData, navigate, isDarkMode]);

  useEffect(() => {
    document.body.style.backgroundColor = isDarkMode ? '#121212' : '#f0f4f8';
    document.body.style.margin = '0';
    return () => {
      document.body.style.backgroundColor = '';
    };
  }, [isDarkMode]);

  useEffect(() => {
    if (apiError) return;
    const estSeconds = Math.max(15, Math.min(90, (Number(totalPages) || 10) * 1.2));
    const step = 90 / (estSeconds * 2);
    const timer = setInterval(() => {
      setProgress((prev) => Math.min(prev + step, 95));
    }, 500);
    return () => clearInterval(timer);
  }, [apiError, totalPages]);

  const fetchLogs = async () => {
    try {
      const response = await fetch('http://localhost:5000/log');
      if (!response.ok) return;
      const data = await response.json();
      const filteredData = data.filter((log) => !log.includes('GET /log HTTP/1.1'));
      if (filteredData.length > 0) {
        setLogs((prevLogs) => [...prevLogs, ...filteredData]);
      }
    } catch (error) {
      console.error('Log polling error:', error);
    }
  };

  useEffect(() => {
    const logInterval = setInterval(fetchLogs, 1000);
    return () => clearInterval(logInterval);
  }, []);

  useEffect(() => {
    if (lastLogRef.current) {
      lastLogRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [logs]);

  const toggleTerminal = () => setShowTerminal((prev) => !prev);

  return (
    <div
      className="min-h-screen flex flex-col items-center"
      style={{
        backgroundColor: isDarkMode ? '#121212' : '#f0f4f8',
        color: isDarkMode ? '#ffffff' : '#000000',
        height: '100vh',
      }}
    >
      <div
        style={{
          backgroundColor: isDarkMode ? '#1f1f1f' : 'rgba(255, 255, 255, 0.8)',
          padding: '10px 20px',
          width: '100%',
          textAlign: 'center',
        }}
      >
        <div
          style={{
            fontWeight: 'bold',
            fontSize: '28px',
            color: isDarkMode ? '#1e90ff' : '#000080',
            fontFamily: 'Sora, Arial, sans-serif',
            letterSpacing: '-1px',
            display: 'inline-block',
          }}
        >
          FGTD
        </div>
      </div>

      <div
        className="w-full max-w-md p-6 rounded-lg shadow-md text-center mt-8"
        style={{
          backgroundColor: isDarkMode ? '#1f1f1f' : '#ffffff',
          boxShadow: isDarkMode ? '0 4px 15px rgba(255,255,255,0.1)' : '0 4px 15px rgba(0,0,0,0.1)',
          border: isDarkMode ? '1px solid #cccccc' : '1px solid #dddddd',
        }}
      >
        <h1 className="text-3xl font-bold mb-4" style={{ color: isDarkMode ? '#1e90ff' : '#000080' }}>
          Querying <span>NCBI E-utilities</span>
        </h1>
        <p className="text-lg mb-8" style={{ color: isDarkMode ? '#cccccc' : '#333333' }}>
          Batch fetching complete GEO Series metadata and PubMed citation counts via NCBI API...
        </p>

        <p style={{ fontSize: '12px', color: isDarkMode ? '#888888' : '#666666', marginBottom: '10px' }}>
          Fetching esearch, esummary, and elink cited-in counts...
        </p>

        {apiError && (
          <div
            style={{
              backgroundColor: '#fff0f0',
              border: '1px solid #ff4c4c',
              borderRadius: '6px',
              padding: '12px 16px',
              marginBottom: '12px',
              color: '#cc0000',
              fontSize: '13px',
              textAlign: 'left',
            }}
          >
            <strong>Error:</strong> {apiError}
            <br />
            <button
              onClick={() => window.history.back()}
              style={{
                marginTop: '8px',
                backgroundColor: '#cc0000',
                color: '#fff',
                border: 'none',
                borderRadius: '4px',
                padding: '5px 14px',
                cursor: 'pointer',
                fontSize: '12px',
              }}
            >
              ← Go back
            </button>
          </div>
        )}

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: '6px' }}>
          <div
            className="rounded-full relative overflow-hidden"
            style={{
              backgroundColor: isDarkMode ? '#333333' : '#e0e0e0',
              width: '70%',
              height: '4px',
            }}
          >
            <div
              style={{
                width: `${progress}%`,
                background: isDarkMode
                  ? 'linear-gradient(to right, #1e90ff, #00bfff)'
                  : 'linear-gradient(to right, #00bfff, #0066cc)',
                height: '100%',
                borderRadius: '4px',
                transition: 'width 0.3s ease',
              }}
            />
          </div>
          <p style={{ marginLeft: '10px', fontSize: '14px', color: isDarkMode ? '#1e90ff' : '#0066cc' }}>
            {Math.round(progress)}%
          </p>
        </div>
      </div>

      <button
        onClick={toggleTerminal}
        style={{
          backgroundColor: isDarkMode ? '#1e90ff' : '#0066cc',
          color: '#ffffff',
          border: 'none',
          padding: '12px 20px',
          borderRadius: '4px',
          cursor: 'pointer',
          marginTop: '20px',
          position: 'fixed',
          bottom: '32px',
          left: '20px',
          boxShadow: '0 4px 15px rgba(0,0,0,0.2)',
        }}
      >
        {showTerminal ? 'Hide Terminal' : 'Show Terminal'}
      </button>

      {showTerminal && (
        <div
          className="fixed bottom-0 left-0 w-full h-1/3 p-4 rounded-t-lg overflow-y-auto shadow-lg"
          style={{
            backgroundColor: isDarkMode ? '#1f1f1f' : '#f9f9f9',
            color: isDarkMode ? '#ffffff' : '#000000',
            padding: '20px',
            overflowY: 'auto',
            borderTop: `1px solid ${isDarkMode ? '#cccccc' : '#dddddd'}`,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
            <h2 style={{ fontSize: '18px', color: isDarkMode ? '#1e90ff' : '#0066cc' }}>Terminal Logs</h2>
            <button
              onClick={toggleTerminal}
              style={{
                backgroundColor: '#ff4d4d',
                color: '#ffffff',
                border: 'none',
                padding: '5px 10px',
                borderRadius: '4px',
                cursor: 'pointer',
              }}
            >
              Close
            </button>
          </div>
          {logs.length > 0 ? (
            logs.map((log, index) => (
              <p
                key={index}
                ref={index === logs.length - 1 ? lastLogRef : null}
                style={{
                  fontFamily: '"Consolas", "Lucida Console", "Courier New", monospace',
                  fontSize: '14px',
                  color: isDarkMode ? '#cccccc' : '#333333',
                  marginBottom: '5px',
                }}
              >
                {log}
              </p>
            ))
          ) : (
            <p style={{ fontFamily: 'Courier New, monospace', fontSize: '14px', color: isDarkMode ? '#cccccc' : '#333333' }}>
              Waiting for backend logs...
            </p>
          )}
        </div>
      )}
    </div>
  );
};

export default ProcessingPage;
