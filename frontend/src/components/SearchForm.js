import React, { useState } from 'react';
import axios from 'axios';
import { useNavigate } from 'react-router-dom'; // Hook per la navigazione
import { FaEnvelope, FaSearch, FaKey, FaDna, FaQuestionCircle, FaInfoCircle, FaCheckCircle, FaExclamationTriangle, FaTimesCircle } from 'react-icons/fa'; // Icone
import logoInPage from './logo_in_page.png';
import meshData from './mesh.json'; // IMPORTO IL FILE JSON DEI MESH TERMS
// IMPORTO IL FILE JSON DEI GENI
import geneData from './GENEINFO_Mammalia_Homo_Sapiens_genes.json';

const toolbarButtonStyle = {
    padding: '6px 12px',
    borderRadius: '4px',
    border: '1px solid #888',
    backgroundColor: 'transparent',
    color: 'inherit',
    cursor: 'pointer',
    fontSize: '12px',
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    transition: 'all 0.2s ease',
};
const FocusWrapper = ({ fieldId, isFocused, onFocus, onClose, children, description, isDarkMode }) => {
    // Stile per l'overlay (sfondo sfocato)
    const overlayStyle = {
        position: 'fixed',
        top: 0,
        left: 0,
        width: '100vw',
        height: '100vh',
        backgroundColor: 'rgba(0, 0, 0, 0.6)', // Sfondo scuro semitrasparente
        backdropFilter: 'blur(8px)', // EFFETTO BLUR
        zIndex: 9998,
        cursor: 'zoom-out',
        opacity: isFocused ? 1 : 0,
        pointerEvents: isFocused ? 'all' : 'none',
        transition: 'opacity 0.3s ease',
    };

    // Stile per il contenitore quando è in focus (al centro)
    const activeContainerStyle = {
        position: 'fixed',
        top: '40%', // Un po' sopra il centro ottico
        left: '50%',
        transform: 'translate(-50%, -50%)',
        zIndex: 9999,
        width: '80%', // Più largo in modalità focus
        maxWidth: '600px',
        transition: 'all 0.4s cubic-bezier(0.25, 0.8, 0.25, 1)',
        boxShadow: '0 20px 50px rgba(0,0,0,0.5)',
        backgroundColor: isDarkMode ? '#2b2b2b' : '#fff', // Sfondo solido necessario
        padding: '20px',
        borderRadius: '12px',
    };

    // Stile normale (nel flusso del form)
    const normalContainerStyle = {
        position: 'relative',
        transition: 'all 0.3s ease',
        zIndex: 1,
    };

    return (
        <>
            {/* Overlay Sfondo (Renderizzato solo se questo campo è quello attivo) */}
            {isFocused && <div style={overlayStyle} onClick={(e) => { e.stopPropagation(); onClose(); }} />}

            {/* Placeholder "Fantasma" per non rompere il layout quando l'elemento si sposta */}
            {isFocused && <div style={{ height: '60px', width: '100%' }}></div>}

            <div 
                onClick={(e) => {
                    // Attiva il focus se non è già attivo
                    if (!isFocused) {
                        e.stopPropagation(); // Evita conflitti
                        onFocus();
                    }
                }}
                style={isFocused ? activeContainerStyle : normalContainerStyle}
            >
                {/* Il campo di input vero e proprio */}
                {children}

                {/* Descrizione aggiuntiva visibile SOLO in focus mode */}
                <div style={{
                    maxHeight: isFocused ? '200px' : '0px',
                    opacity: isFocused ? 1 : 0,
                    overflow: 'hidden',
                    transition: 'all 0.5s ease',
                    marginTop: isFocused ? '15px' : '0',
                }}>
                    <div style={{ 
                        borderTop: `1px solid ${isDarkMode ? '#555' : '#eee'}`, 
                        paddingTop: '10px',
                        color: isDarkMode ? '#ddd' : '#555',
                        fontSize: '14px',
                        lineHeight: '1.5',
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: '10px'
                    }}>
                        <FaInfoCircle size={20} color={isDarkMode ? '#1e90ff' : '#0066cc'} style={{minWidth: '20px'}}/>
                        <p style={{margin: 0}}>{description}</p>
                    </div>
                    {/* Tasto per chiudere esplicitamente */}
                    <div style={{textAlign: 'right', marginTop: '10px'}}>
                        <button 
                            type="button" // Importante: type button per non inviare il form
                            onClick={(e) => { e.stopPropagation(); onClose(); }}
                            style={{
                                background: 'transparent',
                                border: '1px solid #888',
                                color: isDarkMode ? '#fff' : '#333',
                                padding: '5px 15px',
                                borderRadius: '4px',
                                cursor: 'pointer',
                                fontSize: '12px'
                            }}
                        >
                            Done / Close
                        </button>
                    </div>
                </div>
            </div>
        </>
    );
};
const SearchForm = () => {
    
    const [email, setEmail] = useState('');
    // Optional NCBI API key: reads from environment in desktop mode or user input (never hardcoded).
    const [apiKey, setApiKey] = useState('');
    const [query, setQuery] = useState('');
    
    // --- STATI PER KEYWORDS (GENI) ---
    const [keywords, setKeywords] = useState('');
    const [geneSuggestions, setGeneSuggestions] = useState([]);
    const [showGeneSuggestions, setShowGeneSuggestions] = useState(false);

    // --- STATI PER MESH TERMS ---
    const [m_s, setMS] = useState('');
    const [suggestions, setSuggestions] = useState([]); // Per MeSH
    const [showSuggestions, setShowSuggestions] = useState(false); // Per MeSH

    const [fileType, setFileType] = useState('excel');
    const [mode, setMode] = useState('normal');
    const [error, setError] = useState(null);
    const [isDarkMode, setIsDarkMode] = useState(false);
    const [showHelp, setShowHelp] = useState(false); // Stato per la visibilità del messaggio di aiuto
    const [showHelpMode, setShowHelpMode] = useState(false);
    const [generateFile, setGenerateFile] = useState(true); // Default: Yes (True)
    const [Remove, setRemove] = useState(true);
    const navigate = useNavigate();
    const [personalize, setPersonalize] = useState(null);
    const [organism, setOrganism] = useState('');
    const [studyTypes, setStudyTypes] = useState({});
    const toggleDarkMode = () => setIsDarkMode(!isDarkMode);
    const [checkLoading, setCheckLoading] = useState(false);
    const [checkError, setCheckError] = useState(null);
    const [checkResult, setCheckResult] = useState(null);
    const [showPersonalizePrompt, setShowPersonalizePrompt] = useState(false);
    const [confirmLoading, setConfirmLoading] = useState(false);
    const [focusedField, setFocusedField] = useState(null);
    const handleReset = () => {
        setEmail('');
        setApiKey('');
        setQuery('');
        setKeywords('');
        setMS('');
        setFileType('excel');
        setMode('normal');
        setOrganism('');
        setStudyTypes({});
        setGenerateFile(true);
        setRemove(true);
        setPersonalize(null);
        setCheckResult(null);
        setCheckError(null);
        setHasCheckedQuery(false);
        setError(null);
        setSuggestions([]);
        setGeneSuggestions([]);
    };

    // --- FUNZIONE SALVA QUERY ---
    const saveQueryAsJSON = () => {
        const dataToSave = {
            query,
            email,
            apiKey,
            keywords,
            m_s,
            fileType,
            mode,
            generateFile,
            remove: Remove,
            personalize,
            organism,
            studyTypes,
        };

        const blob = new Blob([JSON.stringify(dataToSave, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `FGTD_Query_${query.replace(/\s+/g, '_') || 'export'}.json`;
        link.click();
        URL.revokeObjectURL(url);
    };
    const handleLoadJSON = (e) => {
        const file = e.target.files[0];
        if (!file) return;

        const fileInputTarget = e.target; 

        const reader = new FileReader();
        reader.onload = (event) => {
            try {
                const data = JSON.parse(event.target.result);
                
                if (!data.query && !data.keywords) {
                    throw new Error("Invalid JSON: The file does not appear to be a valid FGTD query.");
                }

                // 1. Popolamento Stati Base
                setQuery(data.query || '');
                setEmail(data.email || '');
                setApiKey(data.apiKey || '');
                setKeywords(data.keywords || '');
                setMS(data.m_s || '');
                setFileType(data.fileType || 'excel');
                setMode(data.mode || 'normal');
                
                // 2. Popolamento Flag Booleani
                setGenerateFile(data.generateFile !== undefined ? data.generateFile : true);
                setRemove(data.remove !== undefined ? data.remove : true);
                setPersonalize(data.personalize !== undefined ? data.personalize : null);

                // 3. Popolamento Filtri (Organism + Study Types)
                setOrganism(data.organism || '');
                setStudyTypes(data.studyTypes || {});

                setFocusedField(null);
                setShowPersonalizePrompt(false);
                console.log("Query loaded successfully!"); 
                
            } catch (err) {
                console.error("Load Error:", err);
                alert("Error loading JSON: " + err.message);
            }
            
            fileInputTarget.value = '';
        };
        reader.readAsText(file);
    };
    const copyToClipboard = () => {
        const fullQuery = buildGeoQueryString();
        if (!fullQuery) return;
        navigator.clipboard.writeText(fullQuery);
        alert("Query copied to clipboard!"); 
    };
    const goToGeo = () => {
        // Richiama la stringa perfetta appena costruita
        const fullQuery = buildGeoQueryString();
        if (!fullQuery) return;

        const base_url = "https://www.ncbi.nlm.nih.gov/gds/";
        
        // Generazione URL finale codificato
        const encodedQuery = encodeURIComponent(fullQuery);
        const url = `${base_url}?term=${encodedQuery}`;
        
        window.open(url, '_blank', 'noopener,noreferrer');
    };
    const buildGeoQueryString = (overrideQuery = null) => {
        const baseQ = (typeof overrideQuery === 'string' ? overrideQuery : query).trim();
        if (!baseQ) return '';

        let term = baseQ;
        term += ' AND "gse"[Filter]';

        if (organism) {
            const organisms = organism.split(',').map(o => o.trim()).filter(Boolean);
            if (organisms.length === 1) {
                term += ` AND "${organisms[0]}"[Organism]`;
            } else if (organisms.length > 1) {
                term += ` AND (${organisms.map(o => `"${o}"[Organism]`).join(' OR ')})`;
            }
        }

        const selectedStudyTypes = Object.keys(studyTypes).filter(type => studyTypes[type]);
        if (selectedStudyTypes.length > 0) {
            const studyTypeQuery = selectedStudyTypes.map(type => `"${type}"[Filter]`).join(' OR ');
            term += ` AND (${studyTypeQuery})`;
        }

        return term;
    };
    const focusDescriptions = {
        email: "Optional (recommended for large batch queries per NCBI E-utilities policy so NCBI can contact you before limiting traffic). Leave blank to use the built-in RFC 2606 placeholder.",
        query: "Type your biological or clinical query here (e.g., 'lung adenocarcinoma', 'diabetes', 'breast cancer'). NCBI eSpell automatically checks for spelling typos.",
        keywords: "Optional. Keywords are searched by exact match inside the GEO title/summary and, when available, the PubMed abstract. For each keyword you enter, a binary column (0/1) will appear in the table — '1' means the term was found.",
        mesh: "Optional. MeSH (Medical Subject Headings) are the official NLM vocabulary used to index PubMed articles. Each term you enter is looked up in the MeSH section of the linked PubMed article and marked 1/0 in the table without excluding datasets lacking a PMID.",
        numPages: "FGTD now queries NCBI E-utilities directly and retrieves all matching GEO Series in batch (no Selenium page limit or reCAPTCHA). Click 'Check Query & filter' to preview the total Series count before running.",
        fileType: "Choose the output format. Excel is recommended for better readability of complex datasets.",
    };
    const closeFocus = () => setFocusedField(null);
    // --- NUOVO STATO: TRACCIA SE LA QUERY È STATA CONTROLLATA ---
    const [hasCheckedQuery, setHasCheckedQuery] = useState(false); 
    
    // --- NUOVO STATO: PER IL MENÙ DI AVVISO PERSONALIZZATO (Warning) ---
    const [showWarningModal, setShowWarningModal] = useState(false);

    // --- NUOVI STATI PER I MODAL DI CONTROLLO QUERY (Empty & Confirm) ---
    const [showEmptyQueryModal, setShowEmptyQueryModal] = useState(false);
    const [showConfirmCheckModal, setShowConfirmCheckModal] = useState(false);

    const allStudyTypes = [
        "Expression profiling by MPSS", "Expression profiling by RT-PCR", "Expression profiling by SAGE",
        "Expression profiling by SNP array", "Expression profiling by array", "Expression profiling by genome tiling array",
        "Expression profiling by high throughput sequencing", "Genome binding/occupancy profiling by SNP array",
        "Genome binding/occupancy profiling by array", "Genome binding/occupancy profiling by genome tiling array",
        "Genome binding/occupancy profiling by high throughput sequencing", "Genome variation profiling by SNP array",
        "Genome variation profiling by array", "Genome variation profiling by genome tiling array",
        "Genome variation profiling by high throughput sequencing", "Methylation profiling by SNP array",
        "Methylation profiling by array", "Methylation profiling by genome tiling array",
        "Methylation profiling by high throughput sequencing", "Non-coding RNA profiling by array",
        "Non-coding RNA profiling by genome tiling array", "Non-coding RNA profiling by high throughput sequencing",
        "Other", "Protein profiling by Mass Spec", "Protein profiling by protein array",
        "SNP genotyping by SNP array", "Third-party reanalysis"
    ];


    // --- FUNZIONI PER AUTOCOMPLETAMENTO MESH TERMS ---
    const handleMeshChange = (e) => {
        const value = e.target.value;
        setMS(value);

        const terms = value.split(',');
        const currentTerm = terms[terms.length - 1].trim().toLowerCase();

        if (currentTerm.length > 1) {
            // Prima i termini che iniziano con quanto digitato, poi quelli che lo
            // contengono: molti descrittori sono invertiti ("Neoplasms, Breast"),
            // quindi il solo prefisso li nasconderebbe.
            const prefix = [];
            const contains = [];
            for (const term of meshData) {
                const lower = term.toLowerCase();
                if (lower.startsWith(currentTerm)) {
                    prefix.push(term);
                } else if (contains.length < 50 && lower.includes(currentTerm)) {
                    contains.push(term);
                }
                if (prefix.length >= 50) break;
            }
            const filteredSuggestions = prefix.concat(contains).slice(0, 50);

            setSuggestions(filteredSuggestions);
            setShowSuggestions(true);
        } else {
            setSuggestions([]);
            setShowSuggestions(false);
        }
    };

    const handleSuggestionClick = (term) => {
        const terms = m_s.split(',');
        terms.pop();
        terms.push(term);
        const newValue = terms.join(', ') + ', ';
        setMS(newValue);
        setSuggestions([]);
        setShowSuggestions(false);
    };

    // --- FUNZIONI PER AUTOCOMPLETAMENTO KEYWORDS (GENI) ---
    const handleKeywordsChange = (e) => {
        const value = e.target.value;
        setKeywords(value);

        const terms = value.split(',');
        const currentTerm = terms[terms.length - 1].trim().toLowerCase();

        if (currentTerm.length > 0) {
            const filteredSuggestions = geneData.filter(gene => {
                const geneName = gene.Symbol || gene; 
                return geneName && geneName.toLowerCase().startsWith(currentTerm);
            }).slice(0, 50);

            setGeneSuggestions(filteredSuggestions);
            setShowGeneSuggestions(true);
        } else {
            setGeneSuggestions([]);
            setShowGeneSuggestions(false);
        }
    };

    const handleGeneSuggestionClick = (item) => {
        const term = item.Symbol || item;
        const terms = keywords.split(',');
        terms.pop(); 
        terms.push(term); 
        const newValue = terms.join(', ') + ', ';
        setKeywords(newValue);
        setGeneSuggestions([]);
        setShowGeneSuggestions(false);
    };

    // ------------------------------------------------

    const isValidEmail = (val) => {
        const trimmed = (val || '').trim();
        if (!trimmed) return true; // Optional: backend silently fills default compliance contact
        const emailRegex = /^[\w.-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
        return emailRegex.test(trimmed);
    };

    const handleCheckQuery = () => {
        closeFocus();
        if (!query || query.trim() === '') {
            setShowEmptyQueryModal(true);
            return;
        }
        setShowConfirmCheckModal(true);
    };

    const performCheckQuery = async (overrideQuery = null) => {
        setShowConfirmCheckModal(false);
        setConfirmLoading(true);
        setHasCheckedQuery(true);
        setCheckLoading(true);
        setCheckError(null);

        const rawText = (typeof overrideQuery === 'string' ? overrideQuery : query).trim();
        const fullQuery = buildGeoQueryString(rawText);

        const requestBody = {
            query: fullQuery,
            raw_query: rawText,
            api_key: apiKey,
            apply_filters: false,
            filters: {},
        };

        try {
            const response = await axios.post('http://localhost:5000/api/check_query', requestBody);
            setCheckResult(response.data);
        } catch (err) {
            setCheckError('Error checking query: ' + err.message);
        } finally {
            setCheckLoading(false);
            setConfirmLoading(false);
        }
    };

    const applySpellingSuggestion = (correctedText) => {
        setQuery(correctedText);
        performCheckQuery(correctedText);
    };

    // Per chiudere il menu dei risultati della query
    const handleCloseCheckResult = (e) => {
        if (e && e.stopPropagation) e.stopPropagation();
        setCheckResult(null);
        setCheckError(null);
        closeFocus();
    };
    const toggleHelp = () => setShowHelp(!showHelp);

    const executeScraping = () => {
        const cleanedMeshTerms = m_s.replace(/,\s*$/, '');
        const cleanedKeywords = keywords.replace(/,\s*$/, '');
        const rawText = query.trim();
        const fullQuery = buildGeoQueryString(rawText);

        const requestData = {
            query: fullQuery,
            raw_query: rawText,
            email: email.trim(),
            api_key: apiKey,
            keywords: cleanedKeywords,
            m_s: cleanedMeshTerms,
            file_type: fileType,
            mode,
            generate_file: generateFile,
            remove: Remove,
            apply_filters: false,
            filters: {},
        };

        setShowWarningModal(false);

        navigate('/processing', {
            state: {
                totalPages: checkResult?.total_pages || 10,
                isDarkMode,
                requestData,
                mode: requestData.mode,
                filters: requestData.filters,
            },
        });
    };

    const handleSubmit = (e) => {
        e.preventDefault();
        closeFocus();
        setError(null);

        if (email.trim() && !isValidEmail(email)) {
            setError("Please enter a valid email address or leave it blank.");
            return;
        }

        if (confirmLoading) {
            setError("Please wait until the filter check is complete.");
            return;
        }

        // Se non ha controllato la query, apri il menu di avviso
        if (!hasCheckedQuery) {
            setShowWarningModal(true);
            return;
        }

        executeScraping();
    };

    return (
        <div
            style={{
                fontFamily: 'Inter, Arial, sans-serif',
                margin: 0,
                padding: 0,
                backgroundColor: isDarkMode ? '#121212' : '#f0f4f8',
                color: isDarkMode ? '#ffffff' : '#000000',
                minHeight: '100vh',
                display: 'flex',
                flexDirection: 'column',
            }}
        >
            {/* Barra superiore */}
            <div
                style={{
                    backgroundColor: isDarkMode ? '#1f1f1f' : 'rgba(255, 255, 255, 0.8)',
                    padding: '10px 20px',
                    boxShadow: '0 2px 10px rgba(0,0,0,0.1)',
                    position: 'relative',
                    zIndex: 1,
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                }}
            >
                <img
                    src={logoInPage}
                    alt="Logo FGTD"
                    style={{
                        height: '40px',
                        marginRight: '10px',
                        display: 'inline-block',
                        borderRadius: '5px',
                    }}
                />
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <button
                        onClick={toggleDarkMode}
                        style={{
                            backgroundColor: 'transparent',
                            color: isDarkMode ? '#ffffff' : '#000080',
                            border: '1px solid',
                            borderColor: isDarkMode ? '#ffffff' : '#000080',
                            padding: '5px 10px',
                            borderRadius: '5px',
                            cursor: 'pointer',
                        }}
                    >
                        {isDarkMode ? 'Light Mode' : 'Dark Mode'}
                    </button>
                    <button
                        onClick={toggleHelp}
                        style={{
                            backgroundColor: 'transparent',
                            color: isDarkMode ? '#ffffff' : '#000080',
                            border: '1px solid',
                            borderColor: isDarkMode ? '#ffffff' : '#000080',
                            padding: '5px 10px',
                            borderRadius: '5px',
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '5px',
                        }}
                    >
                        <FaQuestionCircle /> Help
                    </button>
                </div>
            </div>

            {/* Testo di aiuto */}
            {showHelp && (
                <div
                    style={{
                        position: 'absolute',
                        top: '60px',
                        right: '20px',
                        backgroundColor: isDarkMode ? '#333333' : '#ffffff',
                        color: isDarkMode ? '#ffffff' : '#000000',
                        padding: '20px',
                        borderRadius: '8px',
                        boxShadow: '0 4px 15px rgba(0,0,0,0.2)',
                        zIndex: 2,
                        maxWidth: '300px',
                        fontSize: '14px',
                        lineHeight: '1.5',
                    }}
                >
                    <strong>Welcome to FGTD Desktop App!</strong>
                    <p>
                        This app retrieves complete GEO Series metadata and PubMed citation counts via NCBI E-utilities, organizing objective dataset metrics (Citations, Samples, Date, GPL, Supplementary Files) into interactive sortable tables and Excel exports. Datasets without a linked PMID are preserved with Citations set to 0.
                    </p>
                </div>
            )}

            {/* Contenitore del form */}
            <div
                style={{
                    flex: 1,
                    display: 'flex',
                    justifyContent: 'center',
                    alignItems: 'center',
                    padding: '20px',
                }}
            >
                <div
                    style={{
                            width: '100%',
                            maxWidth: '600px', 
                            margin: '0 auto',   
                            backgroundColor: isDarkMode ? '#1f1f1f' : 'rgba(255, 255, 255, 0.9)',
                            padding: 'clamp(15px, 5vw, 30px)', 
                            borderRadius: '8px',
                            boxShadow: '0 4px 15px rgba(0,0,0,0.1)',
                            boxSizing: 'border-box' 
                        }}
                >
                    <h1
                        style={{
                            fontSize: '32px',
                            marginBottom: '15px',
                            textAlign: 'center',
                            fontFamily: 'Sora, Arial, sans-serif',
                        }}
                    >
                        From Geo To <span style={{ color: isDarkMode ? '#1e90ff' : '#000080' }}>Dataset</span>
                    </h1>
                    <p
                        style={{
                            marginBottom: '25px',
                            textAlign: 'center',
                            fontSize: '14px',
                            lineHeight: '18.5px',
                        }}
                    >
                        Your tool to start your new searches, with just one click! Just enter keywords (We suggest at least 2) and MeSH Terms, and the app will do all the work for you: it will collect scientific information from PubMed and GEO, organize it into an Excel file ready for download. Simplify your search, optimize your time and start your projects immediately with ease (watch out for duplicated elements between keywords and MeSH Terms) You can save your queries as JSON files to your local machine and load it again later. Check our <a href="https://github.com/SorenKK/FGTD/tree/main" target="_blank" rel="noopener noreferrer" style={{ color: isDarkMode ? '#1e90ff' : '#0066cc', fontWeight: 'bold', textDecoration: 'none' }} onMouseEnter={(e) => e.target.style.textDecoration = 'underline'} onMouseLeave={(e) => e.target.style.textDecoration = 'none'}>GitHub Repository</a> for more information and a tutorial step by step.
                    </p>

                    {error && <p style={{ color: 'red' }}>{error}</p>}
                    {confirmLoading && <p style={{ color: isDarkMode ? '#1e90ff' : '#0066cc' }}>Checking query...</p>}

                    {/* --- TOOLBAR DI SERVIZIO CENTRATA --- */}
                    <div style={{
                        display: 'flex',
                        flexDirection: 'column', // Mettiamo i pulsanti sopra e la query sotto se presente
                        alignItems: 'center',
                        gap: '15px',
                        marginBottom: '25px',
                        padding: '15px',
                        backgroundColor: isDarkMode ? '#2b2b2b' : '#f8fafc',
                        borderRadius: '12px',
                        border: `1px solid ${isDarkMode ? '#444' : '#e2e8f0'}`,
                        width: '100%',
                        boxSizing: 'border-box'
                    }}>
                        {/* Contenitore Pulsanti JSON e 快捷预设 */}
                        <div style={{ display: 'flex', gap: '10px', justifyContent: 'center', flexWrap: 'wrap', width: '100%' }}>
                            <button 
                                type="button" 
                                onClick={saveQueryAsJSON} 
                                style={{ ...toolbarButtonStyle, borderColor: isDarkMode ? '#555' : '#ccc' }}
                                onMouseEnter={(e) => e.target.style.backgroundColor = isDarkMode ? '#444' : '#eee'}
                                onMouseLeave={(e) => e.target.style.backgroundColor = 'transparent'}
                            >
                                💾 Save JSON
                            </button>
                            
                            <label 
                                style={{ ...toolbarButtonStyle, borderColor: isDarkMode ? '#555' : '#ccc', cursor: 'pointer' }}
                                onMouseEnter={(e) => e.target.style.backgroundColor = isDarkMode ? '#444' : '#eee'}
                                onMouseLeave={(e) => e.target.style.backgroundColor = 'transparent'}
                            >
                                📂 Load JSON
                                <input type="file" accept=".json" onChange={handleLoadJSON} style={{ display: 'none' }} />
                            </label>
                        </div>

                        {/* Sezione Copia Query GEO (Appare solo se c'è testo) */}
                        {query && (
                            <div style={{ 
                                display: 'flex', 
                                flexDirection: 'column', 
                                alignItems: 'center', 
                                gap: '8px', 
                                width: '100%',
                                borderTop: `1px solid ${isDarkMode ? '#444' : '#e2e8f0'}`,
                                paddingTop: '10px'
                            }}>
                                <span style={{ fontWeight: 'bold', fontSize: '11px', color: isDarkMode ? '#aaa' : '#666' }}>
                                    GEO DATABASE QUERY:
                                </span>
                                <div style={{ display: 'flex', width: '100%', gap: '8px' }}>
                                    <input 
                                        readOnly 
                                        value={buildGeoQueryString()} 
                                        style={{
                                            flex: 1,
                                            padding: '8px 12px',
                                            borderRadius: '4px',
                                            border: '1px solid #ccc',
                                            backgroundColor: isDarkMode ? '#1a1a1a' : '#fff',
                                            color: isDarkMode ? '#fff' : '#333',
                                            fontSize: '12px',
                                            textAlign: 'left' // Meglio allineato a sinistra se la query è lunga
                                        }}
                                    />
                                    
                                    {/* Tasto Copia (Secondario) */}
                                    <button 
                                        type="button" 
                                        onClick={copyToClipboard} 
                                        title="Copy to clipboard"
                                        style={{ 
                                            ...toolbarButtonStyle, 
                                            backgroundColor: isDarkMode ? '#444' : '#eee', 
                                            padding: '8px 12px'
                                        }}
                                    >
                                        Copy
                                    </button>

                                    {/* Tasto Go To GEO (Primario) */}
                                    <button 
                                        type="button" 
                                        onClick={goToGeo} 
                                        style={{ 
                                            ...toolbarButtonStyle, 
                                            backgroundColor: isDarkMode ? '#1e90ff' : '#0066cc', 
                                            color: 'white', 
                                            border: 'none',
                                            fontWeight: 'bold',
                                            padding: '8px 16px'
                                        }}
                                    >
                                        Go to GEO ↗
                                    </button>
                                </div>
                                {/* AGGIUNGI QUESTO SOTTO */}
                                <span style={{ fontSize: '10px', color: '#1e90ff', marginTop: '4px' }}>
                                    * Note: Click on clear all if the GEO web page does not display the expected number of results; GEO's interface can occasionally retain prior filter states.
                                </span>
                            </div>
                        )}
                    </div>

                    <form onSubmit={handleSubmit}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>

                            {/* --- EMAIL SECTION (Wrapped) --- */}
                            <FocusWrapper
                                fieldId="email"
                                isFocused={focusedField === 'email'}
                                onFocus={() => setFocusedField('email')}
                                onClose={closeFocus}
                                description={focusDescriptions.email}
                                isDarkMode={isDarkMode}
                            >
                                <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                                    <FaEnvelope
                                        style={{
                                            position: 'absolute',
                                            top: '50%', // Centrato verticalmente
                                            left: '10px',
                                            transform: 'translateY(-50%)',
                                            color: isDarkMode ? '#ffffff' : '#000080',
                                            pointerEvents: 'none',
                                            zIndex: 1
                                        }}
                                    />
                                    <input
                                        type="email"
                                        placeholder="Email (optional — real email recommended for bulk queries; placeholder used if blank)"
                                        value={email}
                                        onChange={(e) => setEmail(e.target.value)}
                                        style={{
                                            width: '100%',
                                            padding: '10px 10px 10px 40px',
                                            border: '1px solid #ddd',
                                            borderRadius: '4px',
                                            backgroundColor: isDarkMode ? '#333333' : '#ffffff',
                                            color: isDarkMode ? '#ffffff' : '#000000',
                                        }}
                                    />
                                </div>
                            </FocusWrapper>

                            {/* --- NCBI API KEY (facoltativa) --- */}
                            <FocusWrapper
                                fieldId="apiKey"
                                isFocused={focusedField === 'apiKey'}
                                onFocus={() => setFocusedField('apiKey')}
                                onClose={closeFocus}
                                isDarkMode={isDarkMode}
                                description={<>
                                    Optional. Without a key NCBI allows 3 requests per second; with one it
                                    allows 10, so searches over many pages finish faster. Create a free key
                                    from{' '}
                                    <a
                                        href="https://account.ncbi.nlm.nih.gov/settings/"
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        onClick={(e) => e.stopPropagation()}
                                        style={{
                                            color: isDarkMode ? '#1e90ff' : '#0066cc',
                                            fontWeight: 'bold',
                                            textDecoration: 'none'
                                        }}
                                        onMouseEnter={(e) => e.target.style.textDecoration = 'underline'}
                                        onMouseLeave={(e) => e.target.style.textDecoration = 'none'}
                                    >your NCBI account settings</a>, under &quot;API Key Management&quot;.
                                    The key is used only to talk to NCBI and is never sent anywhere else.
                                </>}
                            >
                                <div style={{ position: 'relative', marginBottom: '5px' }}>
                                    <FaKey
                                        style={{
                                            position: 'absolute',
                                            top: '50%',
                                            left: '10px',
                                            transform: 'translateY(-50%)',
                                            color: isDarkMode ? '#ffffff' : '#000080',
                                            pointerEvents: 'none',
                                            zIndex: 1
                                        }}
                                    />
                                    <input
                                        type="text"
                                        placeholder="NCBI API key (optional)"
                                        value={apiKey}
                                        onChange={(e) => setApiKey(e.target.value.trim())}
                                        style={{
                                            width: '100%',
                                            padding: '10px 10px 10px 40px',
                                            border: '1px solid #ddd',
                                            borderRadius: '4px',
                                            backgroundColor: isDarkMode ? '#333333' : '#ffffff',
                                            color: isDarkMode ? '#ffffff' : '#000000',
                                        }}
                                    />
                                </div>
                            </FocusWrapper>

                            {/* --- QUERY SECTION (Wrapped - Include Bottone Check) --- */}
                            <FocusWrapper
                                fieldId="query"
                                isFocused={focusedField === 'query'}
                                onFocus={() => setFocusedField('query')}
                                onClose={closeFocus}
                                description={focusDescriptions.query}
                                isDarkMode={isDarkMode}
                            >
                                <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                                    <div style={{ position: 'relative', flex: 1 }}>
                                        <FaSearch
                                            style={{
                                                position: 'absolute',
                                                top: '50%',
                                                left: '10px',
                                                transform: 'translateY(-50%)',
                                                color: isDarkMode ? '#ffffff' : '#000080',
                                                pointerEvents: 'none',
                                            }}
                                        />
                                        <input
                                            type="text"
                                            placeholder="Search query (e.g., cancer immunotherapy)"
                                            value={query}
                                            onChange={(e) => setQuery(e.target.value)}
                                            required
                                            style={{
                                                width: '100%',
                                                padding: '10px 10px 10px 40px',
                                                border: '1px solid #ddd',
                                                borderRadius: '4px',
                                                backgroundColor: isDarkMode ? '#333333' : '#ffffff',
                                                color: isDarkMode ? '#ffffff' : '#000000',
                                            }}
                                        />
                                    </div>

                                    <div style={{ position: 'relative', fontSize: '14px' }}>
                                        
                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                closeFocus(); // Chiude il focus visivo
                                                if (!query || query.trim() === '') {
                                                    setShowEmptyQueryModal(true);
                                                    return;
                                                }   
                                                setPersonalize(true);
                                                setShowPersonalizePrompt(true);
                                            }}
                                            style={{
                                                padding: '8px 8px',
                                                backgroundColor: isDarkMode ? '#1e90ff' : '#0066cc',
                                                color: '#fff',
                                                border: 'none',
                                                borderRadius: '4px',
                                                cursor: 'pointer',
                                                marginLeft: '10px',
                                                marginRight: '0px',
                                                fontSize: '10px',
                                                whiteSpace: 'nowrap'
                                            }}
                                        >
                                            Check Query & filter
                                        </button>

                                        {/* RISULTATO DEL CHECK (Loading / Error / Success) */}
                                        {(checkLoading || checkResult || checkError) && (
                                            <div style={{
                                                position: 'absolute',
                                                // MODIFICA QUI: Lo posizioniamo SOPRA il bottone (bottom: 100%)
                                                bottom: '120%', 
                                                right: '0', // Allineato a destra
                                                padding: '10px',
                                                backgroundColor: isDarkMode ? '#333333' : '#ffffff',
                                                border: checkError ? '1px solid #ff4c4c' : '1px solid #4caf50',
                                                borderRadius: '6px',
                                                boxShadow: '0 -4px 15px rgba(0, 0, 0, 0.2)', // Ombra verso l'alto
                                                color: isDarkMode ? '#ffffff' : '#000000',
                                                zIndex: 20, // Z-index alto per stare sopra a tutto
                                                minWidth: '200px',
                                                fontSize: '11px',
                                            }}>
                                                {/* Freccina decorativa che punta in basso verso il bottone (Opzionale) */}
                                                <div style={{
                                                    position: 'absolute',
                                                    bottom: '-5px',
                                                    right: '20px',
                                                    width: '10px',
                                                    height: '10px',
                                                    backgroundColor: isDarkMode ? '#333333' : '#ffffff',
                                                    borderRight: checkError ? '1px solid #ff4c4c' : '1px solid #4caf50',
                                                    borderBottom: checkError ? '1px solid #ff4c4c' : '1px solid #4caf50',
                                                    transform: 'rotate(45deg)'
                                                }}></div>

                                                <button
                                                    type="button"
                                                    onClick={handleCloseCheckResult}
                                                    style={{
                                                        position: 'absolute',
                                                        top: '2px',
                                                        right: '5px',
                                                        background: 'transparent',
                                                        border: 'none',
                                                        fontSize: '14px',
                                                        cursor: 'pointer',
                                                        color: 'red',
                                                    }}
                                                >
                                                    ✖
                                                </button>

                                                {checkLoading && <p style={{ margin: 0, fontWeight: 'bold' }}>Checking GEO...</p>}

                                                {checkResult && !checkLoading && (
                                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '5px', marginTop: '5px' }}>
                                                        {checkResult.spelling_suggestion?.has_correction && (
                                                            <div
                                                                style={{
                                                                    padding: '6px 8px',
                                                                    borderRadius: '4px',
                                                                    backgroundColor: isDarkMode ? '#422006' : '#fef3c7',
                                                                    border: '1px solid #f59e0b',
                                                                    color: isDarkMode ? '#fde68a' : '#92400e',
                                                                    marginBottom: '4px',
                                                                }}
                                                            >
                                                                <div>
                                                                    <strong>eSpell Tip:</strong> Did you mean <em>&ldquo;{checkResult.spelling_suggestion.corrected}&rdquo;</em>?
                                                                    {checkResult.spelling_suggestion.corrected_count !== undefined && (
                                                                        <span> ({checkResult.spelling_suggestion.corrected_count} series)</span>
                                                                    )}
                                                                </div>
                                                                <button
                                                                    type="button"
                                                                    onClick={(e) => {
                                                                        e.stopPropagation();
                                                                        applySpellingSuggestion(checkResult.spelling_suggestion.corrected);
                                                                    }}
                                                                    style={{
                                                                        marginTop: '4px',
                                                                        padding: '3px 8px',
                                                                        backgroundColor: '#d97706',
                                                                        color: '#ffffff',
                                                                        border: 'none',
                                                                        borderRadius: '3px',
                                                                        cursor: 'pointer',
                                                                        fontSize: '10px',
                                                                        fontWeight: 'bold',
                                                                    }}
                                                                >
                                                                    Use &ldquo;{checkResult.spelling_suggestion.corrected}&rdquo; &amp; Re-check
                                                                </button>
                                                            </div>
                                                        )}
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                                                            <FaCheckCircle color="green" />
                                                            <span><strong>Total Pages:</strong> {checkResult.total_pages}</span>
                                                        </div>
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                                                            <FaCheckCircle color="green" />
                                                            <span><strong>Series Found:</strong> {checkResult.series_count}</span>
                                                        </div>
                                                    </div>
                                                )}

                                                {checkError && (
                                                    <p style={{ color: '#ff4c4c', margin: 0, marginTop: '5px' }}>
                                                        <FaExclamationTriangle style={{ marginRight: '5px' }}/>
                                                        {checkError}
                                                    </p>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </FocusWrapper>

                            {/* --- KEYWORDS SECTION (Wrapped) --- */}
                            <FocusWrapper
                                fieldId="keywords"
                                isFocused={focusedField === 'keywords'}
                                onFocus={() => setFocusedField('keywords')}
                                onClose={closeFocus}
                                description={focusDescriptions.keywords}
                                isDarkMode={isDarkMode}
                            >
                                <div style={{ position: 'relative' }}>
                                    <FaKey
                                        style={{
                                            position: 'absolute',
                                            top: '50%',
                                            left: '10px',
                                            transform: 'translateY(-50%)',
                                            color: isDarkMode ? '#ffffff' : '#000080',
                                            pointerEvents: 'none',
                                        }}
                                    />
                                    <input
                                        type="text"
                                        placeholder="Keywords (e.g. TP53, aging, skin) unlisted words are also accepted."
                                        value={keywords}
                                        onChange={handleKeywordsChange}
                                        onBlur={() => setTimeout(() => setShowGeneSuggestions(false), 200)}
                                        autoComplete="off"
                                        style={{
                                            width: '100%',
                                            padding: '10px 10px 10px 40px',
                                            border: '1px solid #ddd',
                                            borderRadius: '4px',
                                            backgroundColor: isDarkMode ? '#333333' : '#ffffff',
                                            color: isDarkMode ? '#ffffff' : '#000000',
                                        }}
                                    />
                                    {/* LISTA DEI SUGGERIMENTI GENI */}
                                    {showGeneSuggestions && geneSuggestions.length > 0 && (
                                        <ul style={{
                                            position: 'absolute',
                                            top: '100%',
                                            left: 0,
                                            width: '100%',
                                            maxHeight: '200px',
                                            overflowY: 'auto',
                                            backgroundColor: isDarkMode ? '#444' : '#fff',
                                            border: '1px solid #ccc',
                                            borderRadius: '0 0 4px 4px',
                                            zIndex: 1000,
                                            listStyle: 'none',
                                            padding: 0,
                                            margin: 0,
                                            boxShadow: '0 4px 6px rgba(0,0,0,0.1)'
                                        }}>
                                            {geneSuggestions.map((suggestion, index) => {
                                                const displayLabel = suggestion.Symbol || suggestion;
                                                return (
                                                    <li
                                                        key={index}
                                                        onClick={() => handleGeneSuggestionClick(suggestion)}
                                                        style={{
                                                            padding: '10px',
                                                            cursor: 'pointer',
                                                            borderBottom: isDarkMode ? '1px solid #555' : '1px solid #eee',
                                                            color: isDarkMode ? '#fff' : '#000',
                                                            fontSize: '13px'
                                                        }}
                                                        onMouseEnter={(e) => {
                                                            e.target.style.backgroundColor = isDarkMode ? '#1e90ff' : '#f0f0f0';
                                                            e.target.style.color = isDarkMode ? '#fff' : '#000';
                                                        }}
                                                        onMouseLeave={(e) => {
                                                            e.target.style.backgroundColor = 'transparent';
                                                            e.target.style.color = isDarkMode ? '#fff' : '#000';
                                                        }}
                                                    >
                                                        {displayLabel}
                                                    </li>
                                                );
                                            })}
                                        </ul>
                                    )}
                                </div>
                            </FocusWrapper>

                            {/* --- MESH TERMS SECTION (Wrapped) --- */}
                            <FocusWrapper
                                fieldId="mesh"
                                isFocused={focusedField === 'mesh'}
                                onFocus={() => setFocusedField('mesh')}
                                onClose={closeFocus}
                                description={focusDescriptions.mesh}
                                isDarkMode={isDarkMode}
                            >
                                <div style={{ position: 'relative' }}>
                                    <FaDna
                                        style={{
                                            position: 'absolute',
                                            top: '50%',
                                            left: '10px',
                                            transform: 'translateY(-50%)',
                                            color: isDarkMode ? '#ffffff' : '#000080',
                                            pointerEvents: 'none',
                                        }}
                                    />
                                    <input
                                        type="text"
                                        placeholder="MeSH Terms (e.g.Human, Mice) - Start typing..."
                                        value={m_s}
                                        onChange={handleMeshChange}
                                        onBlur={() => setTimeout(() => setShowSuggestions(false), 200)}
                                        autoComplete="off"
                                        style={{
                                            width: '100%',
                                            padding: '10px 10px 10px 40px',
                                            border: '1px solid #ddd',
                                            borderRadius: '4px',
                                            backgroundColor: isDarkMode ? '#333333' : '#ffffff',
                                            color: isDarkMode ? '#ffffff' : '#000000',
                                        }}
                                    />
                                    {/* LISTA DEI SUGGERIMENTI MESH */}
                                    {showSuggestions && suggestions.length > 0 && (
                                        <ul style={{
                                            position: 'absolute',
                                            top: '100%',
                                            left: 0,
                                            width: '100%',
                                            maxHeight: '200px',
                                            overflowY: 'auto',
                                            backgroundColor: isDarkMode ? '#444' : '#fff',
                                            border: '1px solid #ccc',
                                            borderRadius: '0 0 4px 4px',
                                            zIndex: 1000,
                                            listStyle: 'none',
                                            padding: 0,
                                            margin: 0,
                                            boxShadow: '0 4px 6px rgba(0,0,0,0.1)'
                                        }}>
                                            {suggestions.map((suggestion, index) => (
                                                <li
                                                    key={index}
                                                    onClick={() => handleSuggestionClick(suggestion)}
                                                    style={{
                                                        padding: '10px',
                                                        cursor: 'pointer',
                                                        borderBottom: isDarkMode ? '1px solid #555' : '1px solid #eee',
                                                        color: isDarkMode ? '#fff' : '#000',
                                                        fontSize: '13px'
                                                    }}
                                                    onMouseEnter={(e) => {
                                                        e.target.style.backgroundColor = isDarkMode ? '#1e90ff' : '#f0f0f0';
                                                        e.target.style.color = isDarkMode ? '#fff' : '#000';
                                                    }}
                                                    onMouseLeave={(e) => {
                                                        e.target.style.backgroundColor = 'transparent';
                                                        e.target.style.color = isDarkMode ? '#fff' : '#000';
                                                    }}
                                                >
                                                    {suggestion}
                                                </li>
                                            ))}
                                        </ul>
                                    )}
                                </div>
                            </FocusWrapper>

                            {/* --- FULL BATCH RETRIEVAL INFO (Wrapped) --- */}
                            <FocusWrapper
                                fieldId="numPages"
                                isFocused={focusedField === 'numPages'}
                                onFocus={() => setFocusedField('numPages')}
                                onClose={closeFocus}
                                description={focusDescriptions.numPages}
                                isDarkMode={isDarkMode}
                            >
                                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                                    <span style={{ fontSize: '13px', fontWeight: '600', color: isDarkMode ? '#63b3ed' : '#0066cc' }}>
                                        Batch Mode: Complete E-utilities Retrieval
                                    </span>
                                    {checkResult?.series_count !== undefined && (
                                        <span style={{ fontSize: '12px', color: isDarkMode ? '#cccccc' : '#333333' }}>
                                            (All {checkResult.series_count} matching GeoSeries will be retrieved)
                                        </span>
                                    )}
                                </div>
                            </FocusWrapper>


                            <select
                                value={fileType}
                                onChange={(e) => setFileType(e.target.value)}
                                style={{
                                    padding: '10px',
                                    border: '1px solid #ddd',
                                    borderRadius: '4px',
                                    backgroundColor: !generateFile ? (isDarkMode ? '#555555' : '#cccccc') : (isDarkMode ? '#333333' : '#ffffff'),
                                    color: !generateFile ? (isDarkMode ? '#888888' : '#666666') : (isDarkMode ? '#ffffff' : '#000000'),
                                    cursor: 'pointer',
                                }}
                            >
                                <option value="excel">
                                    {generateFile ? "Xlsx (recommended)" : ""} {/* Mostra il testo solo se generateFile è true */}
                                </option>
                                <option value="csv">
                                    {generateFile ? "CSV" : ""} {/* Mostra il testo solo se generateFile è true */}
                                </option>
                            </select>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '170px', marginBottom: '15px' }}>
                                <label style={{ fontWeight: 'bold', whiteSpace: 'nowrap' }}>
                                    Automatic download of unfiltered file?
                                </label>
                                <select
                                    value={generateFile ? "yes" : "no"} // Mostra "yes" o "no" in base al valore di generateFile
                                    onChange={(e) => setGenerateFile(e.target.value === "yes")} // Converte "yes" in true e "no" in false
                                    style={{
                                        padding: '5px',
                                        border: '1px solid #ddd',
                                        borderRadius: '4px',
                                        backgroundColor: isDarkMode ? '#333333' : '#ffffff',
                                        color: isDarkMode ? '#ffffff' : '#000000',
                                        width: "80px",
                                    }}
                                >
                                    <option value="yes">Yes</option>
                                    <option value="no">No</option>
                                </select>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '269px', marginBottom: '15px' }}>
                                <label style={{ fontWeight: 'bold', whiteSpace: 'nowrap' }}>
                                    Remove empty columns?
                                </label>
                                <select
                                    value={Remove ? "yes" : "no"} // Mostra "yes" o "no" in base al valore di Remove
                                    onChange={(e) => setRemove(e.target.value === "yes")} // Converte "yes" in true e "no" in false
                                    style={{
                                        padding: '5px',
                                        border: '1px solid #ddd',
                                        borderRadius: '4px',
                                        backgroundColor: isDarkMode ? '#333333' : '#ffffff',
                                        color: isDarkMode ? '#ffffff' : '#000000',
                                        width: "80px",
                                    }}
                                >
                                    <option value="yes">Yes</option>
                                    <option value="no">No</option>
                                </select>
                            </div>
                            {/* Selettore per Normal/Ultra Mode */}
                            <div style={{ position: 'relative', display: 'flex', alignItems: 'center', marginBottom: '15px', }}>
                                <button
                                    onClick={(e) => {
                                        e.preventDefault();
                                        setShowHelpMode(!showHelpMode);
                                    }}
                                    style={{
                                        backgroundColor: 'transparent',
                                        border: 'none',
                                        cursor: 'pointer',
                                        display: 'flex',
                                        alignItems: 'center',
                                        color: isDarkMode ? '#ffffff' : '#000080',
                                    }}
                                >
                                    <FaQuestionCircle
                                        style={{
                                            color: isDarkMode ? '#ffffff' : '#000080',
                                            fontSize: '18px',
                                        }}
                                    />
                                </button>
                                <label style={{ fontWeight: 'bold', fontSize: '14px', flex: '1' }}>
                                    <select
                                        value={mode}
                                        onChange={(e) => setMode(e.target.value)}
                                        style={{
                                            marginLeft: '205px',
                                            padding: '10px',
                                            border: '1px solid #ddd',
                                            borderRadius: '4px',
                                            backgroundColor: isDarkMode ? '#333333' : '#ffffff',
                                            color: isDarkMode ? '#ffffff' : '#000000',
                                        }}
                                    >
                                        <option value="normal">Normal Mode</option>
                                        <option value="ultra">Ultra Mode</option>
                                    </select>
                                </label>
                                <div
                                    style={{
                                        position: "relative",
                                        marginLeft: "10px",
                                    }}
                                ></div>
                            </div>

                            {/* Messaggio di aiuto per le modalità */}
                            {showHelpMode && (
                                <div
                                    style={{
                                        position: 'relative',
                                        bottom: '10px',
                                        left: '30px',
                                        backgroundColor: isDarkMode ? '#333333' : '#ffffff',
                                        color: isDarkMode ? '#ffffff' : '#000000',
                                        padding: '10px',
                                        borderRadius: '8px',
                                        boxShadow: '0 4px 15px rgba(0,0,0,0.2)',
                                        zIndex: 3,
                                        maxWidth: '150px',
                                        fontSize: '14px',
                                        lineHeight: '1.5',
                                        border: `1px solid ${isDarkMode ? '#ffffff' : '#000080'}`,
                                    }}
                                >
                                    <p>
                                        Both modes retrieve complete GEO Series via NCBI E-utilities and preserve datasets without a PMID (setting Citations to 0).
                                    </p>
                                </div>
                            )}
                        </div>
                        <button
                            type="submit"
                            disabled={confirmLoading}
                            style={{
                                backgroundColor: confirmLoading ? '#888' : (isDarkMode ? '#1e90ff' : '#0066cc'),
                                cursor: confirmLoading ? 'not-allowed' : 'pointer',
                                color: '#ffffff',
                                border: 'none',
                                padding: '12px',
                                borderRadius: '4px',
                                marginTop: '20px',
                                width: '100%',
                                fontFamily: 'Inter, Arial, sans-serif',
                                fontSize: '16px',
                            }}
                        >
                            {confirmLoading ? 'Loading...' : 'Start exploring!'}
                        </button>
                        <button
                            type="button"
                            onClick={handleReset}
                            style={{
                                backgroundColor: isDarkMode ? '#555' : '#ccc',
                                cursor: 'pointer',
                                color: isDarkMode ? '#fff' : '#000',
                                border: 'none',
                                padding: '12px',
                                borderRadius: '4px',
                                marginTop: '10px',
                                width: '100%',
                                fontFamily: 'Inter, Arial, sans-serif',
                                fontSize: '16px',
                            }}
                        >
                            Reset Fields
                        </button>

                    </form>
                    {/* --- MODALE FILTRI AVANZATI (CENTRATA) --- */}
                    {personalize && showPersonalizePrompt && (
                        <>
                            {/* 1. Sfondo scuro (Backdrop) per i filtri */}
                            <div 
                                onClick={() => setShowPersonalizePrompt(false)} // Chiude se si clicca fuori
                                style={{
                                    position: 'fixed',
                                    top: 0,
                                    left: 0,
                                    width: '100vw',
                                    height: '100vh',
                                    backgroundColor: 'rgba(0,0,0,0.7)', // Sfondo scuro
                                    backdropFilter: 'blur(5px)', // Blur aggiuntivo
                                    zIndex: 10000, // Più alto del FocusWrapper (che è 9999)
                                }}
                            />

                            {/* 2. Il Contenitore del Menù (Centrato) */}
                            <div style={{
                                position: 'fixed',
                                top: '50%',
                                left: '50%',
                                transform: 'translate(-50%, -50%)', // Centratura perfetta
                                width: '90%',
                                maxWidth: '500px', // Larghezza massima ottimale
                                maxHeight: '85vh', // Non supera l'altezza dello schermo
                                overflowY: 'auto', // Scroll interno se i filtri sono tanti
                                backgroundColor: isDarkMode ? '#222' : '#fff',
                                color: isDarkMode ? '#fff' : '#000',
                                borderRadius: '12px', // Bordi arrotondati
                                boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)', // Ombra profonda
                                padding: '25px',
                                zIndex: 10001, // Sopra lo sfondo (10000)
                                border: `1px solid ${isDarkMode ? '#444' : '#ddd'}`,
                            }}>
                                
                                {/* Intestazione Modale */}
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
                                    <h3 style={{ margin: 0 }}>
                                        <span style={{ color: isDarkMode ? '#ffffff' : '#000000' }}>Advanced</span>{' '}
                                        <span style={{ color: '#3182ce' }}>Filters</span>
                                    </h3>
                                    <button 
                                        onClick={() => setShowPersonalizePrompt(false)} 
                                        style={{
                                            background: 'transparent',
                                            border: 'none',
                                            color: isDarkMode ? '#fff' : '#000',
                                            fontSize: '20px',
                                            cursor: 'pointer'
                                        }}
                                    >
                                        ✖
                                    </button>
                                </div>

                                {/* Nota esplicativa: chiarisce la provenienza dei filtri e perché
                                    conviene usarli da qui invece di scrivere la sintassi a mano. */}
                                <div style={{
                                    border: `1px solid ${isDarkMode ? '#2c5282' : '#bee3f8'}`,
                                    backgroundColor: isDarkMode ? '#1a2a3a' : '#ebf8ff',
                                    borderRadius: '6px',
                                    padding: '12px',
                                    marginBottom: '15px',
                                    fontSize: '12px',
                                    lineHeight: '1.6',
                                    color: isDarkMode ? '#cbd5e0' : '#2d3748'
                                }}>
                                    <div style={{ fontWeight: 'bold', marginBottom: '6px', color: isDarkMode ? '#63b3ed' : '#2b6cb0' }}>
                                        These are GEO's own filters
                                    </div>
                                    The options below are the native filters that NCBI GEO DataSets offers for
                                    your query. FGTD reports them exactly as GEO provides them &mdash; it does not
                                    rename, reinterpret or add filtering criteria of its own.
                                    <div style={{ marginTop: '8px' }}>
                                        Set them here instead of typing filter syntax into the search box: FGTD
                                        builds the advanced query for you, so there is no GEO syntax to get wrong.
                                    </div>
                                </div>

                                <p style={{ fontStyle: 'italic', fontWeight: 'bold', fontSize: '12px', marginBottom: '10px', color: isDarkMode ? '#aaa' : '#666' }}>
                                    (Checking the query is required to enable these filters in the research.)
                                </p>

                                {/* --- QUI INIZIA IL CONTENUTO DEI TUOI FILTRI (Copiato dal tuo codice originale) --- */}
                                
                                {/* Organism */}
                                <div style={{
                                    border: isDarkMode ? '1px solid #555' : '1px solid #ccc',
                                    padding: '10px',
                                    marginBottom: '15px',
                                    backgroundColor: isDarkMode ? '#333' : '#f9f9f9',
                                    borderRadius: '6px'
                                }}>
                                    <label><strong>Organism</strong></label>
                                    <input
                                        type="text"
                                        value={organism || ''}
                                        onChange={(e) => setOrganism(e.target.value)}
                                        style={{
                                            width: '100%',
                                            padding: '8px',
                                            marginTop: '5px',
                                            backgroundColor: isDarkMode ? '#555' : '#fff',
                                            color: isDarkMode ? '#fff' : '#000',
                                            border: '1px solid',
                                            borderColor: isDarkMode ? '#888' : '#ccc',
                                            borderRadius: '4px',
                                            maxHeight: '100px',
                                            overflowY: 'scroll',
                                            fontSize: '18px',
                                        }}
                                        placeholder='e.g. homo sapiens, mice'
                                    />
                                </div>

                                {/* Study Types */}
                                <div style={{ marginBottom: '15px' }}>
                                    <strong>Study Types</strong>
                                    <div style={{ maxHeight: '250px', overflowY: 'scroll', border: '1px solid #ccc', padding: '5px', borderRadius: '4px', marginTop: '5px', fontSize: '18px' }}>
                                        {allStudyTypes.map(type => (
                                            <div key={type}>
                                                <input
                                                    type="checkbox"
                                                    checked={!!studyTypes[type]}
                                                    onChange={() => setStudyTypes(prev => ({ ...prev, [type]: !prev[type] }))}
                                                /> {type}
                                            </div>
                                        ))}
                                    </div>
                                </div>

                                {/* Fine-grained clinical & raw-file filters are intentionally omitted from the GEO query
                                    to prevent false-negative drops and are handled locally via series_matrix header sniffing. */}
                                <div style={{ fontSize: '12px', color: isDarkMode ? '#94a3b8' : '#475569', marginBottom: '15px', padding: '8px 10px', borderRadius: '6px', backgroundColor: isDarkMode ? '#1e293b' : '#f1f5f9' }}>
                                    Only <strong>Organism</strong> and <strong>Study Types</strong> are applied at query time to maximize recall. Raw data availability (IDAT/FASTQ), clinical age, and tissue groups are parsed locally from <code>series_matrix</code> headers.
                                </div>

                                {/* ACTION BUTTONS */}

                                <button
                                    onClick={() => {
                                        // 1. Chiudi IMMEDIATAMENTE la modale dei filtri
                                        setShowPersonalizePrompt(false); 
                                        
                                        // 2. Lancia la logica di controllo (che aprirà la modale di conferma "Yes, Check")
                                        handleCheckQuery();
                                    }}
                                    disabled={confirmLoading}
                                    style={{
                                        width: '100%',
                                        backgroundColor: confirmLoading ? '#a0aec0' : '#0066cc',
                                        color: 'white',
                                        padding: '12px',
                                        border: 'none',
                                        borderRadius: '6px',
                                        cursor: confirmLoading ? 'not-allowed' : 'pointer',
                                        fontWeight: 'bold',
                                        fontSize: '15px',
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        gap: '10px'
                                    }}
                                >
                                    {confirmLoading ? 'Processing...' : 'Confirm & Check Query'}
                                </button>
                                
                                {/* Style per lo spinner interno se serve */}
                                <style>{`
                                    @keyframes spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }
                                `}</style>
                            </div>
                        </>
                    )}

                    {/* --- MENÙ PERSONALIZZATO DI AVVISO (WARNING MODAL) --- */}
                    {showWarningModal && (
                        <div style={{
                            position: 'fixed',
                            top: 0,
                            left: 0,
                            width: '100%',
                            height: '100%',
                            backgroundColor: 'rgba(0,0,0,0.7)',
                            display: 'flex',
                            justifyContent: 'center',
                            alignItems: 'center',
                            zIndex: 10002 
                        }}>
                            <div style={{
                                backgroundColor: isDarkMode ? '#1f1f1f' : '#ffffff',
                                padding: '30px',
                                borderRadius: '10px',
                                maxWidth: '450px',
                                width: '90%',
                                boxShadow: '0 4px 15px rgba(0,0,0,0.3)',
                                border: `1px solid ${isDarkMode ? '#333' : '#ddd'}`,
                                textAlign: 'center',
                                color: isDarkMode ? '#ffffff' : '#000000',
                                display: 'flex',
                                flexDirection: 'column',
                                alignItems: 'center'
                            }}>
                                <FaExclamationTriangle size={40} color={'#ffcc00'} style={{ marginBottom: '15px' }} />
                                
                                <h3 style={{ marginBottom: '15px', fontFamily: 'Sora, sans-serif' }}>
                                    Wait a moment!
                                </h3>
                                
                                <p style={{ marginBottom: '25px', lineHeight: '1.5', fontSize: '14px' }}>
                                    You haven't checked the query results or applied filters yet.<br/><br/>
                                    We strongly suggest checking the data volume before proceeding to avoid empty results or long waiting times.
                                </p>

                                <div style={{ display: 'flex', gap: '15px', justifyContent: 'center' }}>
                                    <button
                                        onClick={() => {
                                            setShowWarningModal(false);
                                            if (!query || query.trim() === '') {
                                                setShowEmptyQueryModal(true);
                                                return;
                                            }
                                            setPersonalize(true);
                                            setShowPersonalizePrompt(true);
                                        }}
                                        style={{
                                            padding: '10px 20px',
                                            borderRadius: '5px',
                                            border: `1px solid ${isDarkMode ? '#fff' : '#000080'}`,
                                            backgroundColor: 'transparent',
                                            color: isDarkMode ? '#fff' : '#000080',
                                            cursor: 'pointer',
                                            fontWeight: 'bold'
                                        }}
                                    >
                                        Check Filters
                                    </button>

                                    <button
                                        onClick={() => {
                                            setShowWarningModal(false); // Chiudi modale
                                            executeScraping(); // Esegui scraping
                                        }}
                                        style={{
                                            padding: '10px 20px',
                                            borderRadius: '5px',
                                            border: 'none',
                                            backgroundColor: isDarkMode ? '#1e90ff' : '#0066cc',
                                            color: '#fff',
                                            cursor: 'pointer',
                                            fontWeight: 'bold'
                                        }}
                                    >
                                        Continue Anyway
                                    </button>
                                </div>
                            </div>
                        </div>
                    )}

                    {/* --- 🆕 MODALE 1: QUERY VUOTA --- */}
                    {showEmptyQueryModal && (
                        <div style={{
                            position: 'fixed',
                            top: 0,
                            left: 0,
                            width: '100%',
                            height: '100%',
                            backgroundColor: 'rgba(0,0,0,0.7)',
                            display: 'flex',
                            justifyContent: 'center',
                            alignItems: 'center',
                            zIndex: 10002 
                        }}>
                            <div style={{
                                backgroundColor: isDarkMode ? '#1f1f1f' : '#ffffff',
                                padding: '30px',
                                borderRadius: '10px',
                                maxWidth: '400px',
                                width: '90%',
                                boxShadow: '0 4px 15px rgba(0,0,0,0.3)',
                                border: `1px solid ${isDarkMode ? '#333' : '#ddd'}`,
                                textAlign: 'center',
                                color: isDarkMode ? '#ffffff' : '#000000',
                                display: 'flex',
                                flexDirection: 'column',
                                alignItems: 'center'
                            }}>
                                <FaTimesCircle size={40} color={'#ff4c4c'} style={{ marginBottom: '15px' }} />
                                
                                <h3 style={{ marginBottom: '15px', fontFamily: 'Sora, sans-serif' }}>
                                    Missing Query
                                </h3>
                                
                                <p style={{ marginBottom: '25px', lineHeight: '1.5', fontSize: '14px' }}>
                                    Please enter a search query before checking results.
                                </p>

                                <button
                                    onClick={() => setShowEmptyQueryModal(false)}
                                    style={{
                                        padding: '10px 30px',
                                        borderRadius: '5px',
                                        border: 'none',
                                        backgroundColor: isDarkMode ? '#1e90ff' : '#0066cc',
                                        color: '#fff',
                                        cursor: 'pointer',
                                        fontWeight: 'bold'
                                    }}
                                >
                                    OK
                                </button>
                            </div>
                        </div>
                    )}

                    {/* --- 🆕 MODALE 2: CONFERMA CHECK QUERY --- */}
                    {showConfirmCheckModal && (
                        <div style={{
                            position: 'fixed',
                            top: 0,
                            left: 0,
                            width: '100%',
                            height: '100%',
                            backgroundColor: 'rgba(0,0,0,0.7)',
                            display: 'flex',
                            justifyContent: 'center',
                            alignItems: 'center',
                            zIndex: 10002 
                        }}>
                            <div style={{
                                backgroundColor: isDarkMode ? '#1f1f1f' : '#ffffff',
                                padding: '30px',
                                borderRadius: '10px',
                                maxWidth: '450px',
                                width: '90%',
                                boxShadow: '0 4px 15px rgba(0,0,0,0.3)',
                                border: `1px solid ${isDarkMode ? '#333' : '#ddd'}`,
                                textAlign: 'center',
                                color: isDarkMode ? '#ffffff' : '#000000',
                                display: 'flex',
                                flexDirection: 'column',
                                alignItems: 'center'
                            }}>
                                <FaQuestionCircle size={40} color={isDarkMode ? '#1e90ff' : '#0066cc'} style={{ marginBottom: '15px' }} />
                                
                                <h3 style={{ marginBottom: '15px', fontFamily: 'Sora, sans-serif' }}>
                                    Confirm Check
                                </h3>
                                
                                <p style={{ marginBottom: '25px', lineHeight: '1.5', fontSize: '14px' }}>
                                    Are you sure you want to check the query:<br/><br/>
                                    <strong>"{query}"</strong>?
                                </p>

                                <div style={{ display: 'flex', gap: '15px', justifyContent: 'center' }}>
                                    <button
                                        onClick={() => setShowConfirmCheckModal(false)}
                                        style={{
                                            padding: '10px 20px',
                                            borderRadius: '5px',
                                            border: `1px solid ${isDarkMode ? '#fff' : '#555'}`,
                                            backgroundColor: 'transparent',
                                            color: isDarkMode ? '#fff' : '#555',
                                            cursor: 'pointer',
                                            fontWeight: 'bold'
                                        }}
                                    >
                                        Cancel
                                    </button>

                                    <button
                                        onClick={() => performCheckQuery()}
                                        style={{
                                            padding: '10px 20px',
                                            borderRadius: '5px',
                                            border: 'none',
                                            backgroundColor: isDarkMode ? '#1e90ff' : '#0066cc',
                                            color: '#fff',
                                            cursor: 'pointer',
                                            fontWeight: 'bold'
                                        }}
                                    >
                                        Yes, Check
                                    </button>
                                </div>
                            </div>
                        </div>
                    )}

                </div>
            </div>
            
            {/* Footer */}
            <footer
                style={{
                    backgroundColor: isDarkMode ? '#1f1f1f' : '#ffffff',
                    color: isDarkMode ? '#ffffff' : '#000000',
                    textAlign: 'center',
                    padding: '10px 0',
                    borderTop: `1px solid ${isDarkMode ? '#333333' : '#dddddd'}`,
                    fontSize: '14px',
                }}
            >
                <p>&copy; 2026 FGTD Desktop App. All rights reserved. 
                    If you found the tool useful, consider leaving a review or sharing it with colleagues and cite: ...
                </p>
            </footer>
        </div>
    );
};

export default SearchForm;