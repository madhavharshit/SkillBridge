# SkillBridge AR
### AI-Powered Knowledge Preservation and Augmented Reality Training

SkillBridge AR is an AI-powered knowledge-transfer platform designed to preserve technical expertise and make it accessible to future generations of workers.

It transforms technical manuals and training videos into searchable knowledge, generates draft Standard Operating Procedures (SOPs), supports expert review, and delivers approved procedures through a mobile training application with image-based Augmented Reality (AR).

## Key Features

- **Document RAG:** Upload PDF manuals, retrieve relevant information, and ask questions with source references.
- **Video RAG:** Transcribe training videos, search timestamped transcript segments, and retrieve relevant instructions.
- **AI-Assisted SOP Generation:** Convert source material into structured procedure drafts containing steps, tools, and warnings.
- **Expert Review:** Edit, approve, or reject generated procedures before they become available for training.
- **Mobile Training:** Access approved SOPs, navigate instructions, complete quizzes, and record training progress.
- **AR Guidance:** Recognize a configured image target and display the selected procedure's current instruction and safety warning.
- **Multilingual Support:** English and Japanese options for supported question-answering and SOP-drafting workflows.

## Application Screenshots

### 1. Dashboard Overview

![SkillBridge AR Dashboard](docs/screenshots/dashboard-overview.jpeg)

### 2. Document Knowledge Retrieval

![Document RAG](docs/screenshots/document-rag.jpeg)

### 3. Video Knowledge Retrieval

![Video RAG](docs/screenshots/video-rag.png)

### 4. SOP Generation and Expert Review

![SOP Review](docs/screenshots/sop-review.jpeg)

### 5. Approved Training Library

![Approved Procedures](docs/screenshots/approved-procedures.png)

### 6. Mobile Training Application

![Mobile Training](docs/screenshots/mobile-training.png)

### 7. Augmented Reality Guidance

![AR Guidance](docs/screenshots/ar-guidance.jpeg)

### 8. Training Progress

![Training Progress](docs/screenshots/training-progress.png)

## System Architecture

```mermaid
flowchart TD
    A[PDF Manuals] --> B[Document Processing]
    C[Training Videos] --> D[Whisper Transcription]
    B --> E[Chunks and Embeddings]
    D --> E
    E --> F[FAISS Vector Retrieval]

    G[React Dashboard] <--> H[FastAPI Backend]
    H --> F
    F --> I[Context-Based Q&A]
    E --> J[Source-Based SOP Drafting]

    J --> K[Expert Review]
    K --> L{Approved?}
    L -->|Yes| M[Approved SOP Library]
    L -->|No| K

    M --> N[Expo Mobile App]
    N --> O[Steps, Quiz and Progress]
    N --> P[MindAR + A-Frame]
    P --> Q[AR Instruction Overlay]

    H <--> R[(PostgreSQL)]
```

### Main Components

| Component | Implementation |
|---|---|
| Web dashboard | React, JavaScript |
| Backend API | Python, FastAPI |
| Database | PostgreSQL |
| Document and video retrieval | Embeddings, FAISS |
| Local language model | Ollama, Qwen2.5:3b |
| Speech transcription | Whisper-based transcription |
| Mobile application | React Native, Expo |
| Augmented reality | MindAR, A-Frame |

## End-to-End Workflow

```mermaid
flowchart LR
    A[Upload Manual or Video]
    B[Process and Index]
    C[Retrieve Relevant Knowledge]
    D[Generate SOP Draft]
    E[Expert Review]
    F[Approve Procedure]
    G[Mobile Training]
    H[AR Guidance]
    I[Quiz and Progress]

    A --> B --> C --> D --> E
    E -->|Needs Changes| D
    E -->|Approved| F --> G --> H
    G --> I
```

1. **Capture:** Upload a technical PDF or training video.
2. **Process:** Extract document text or transcribe video speech, then create searchable embeddings.
3. **Retrieve:** Find relevant source passages or timestamped transcript segments for user questions.
4. **Generate:** Draft an SOP from the selected manual or the selected video's stored transcript. Visual analysis is available separately in the dashboard.
5. **Review:** A human reviewer verifies and edits the procedure before approval.
6. **Train:** Workers access approved procedures through the mobile app.
7. **Guide and track:** AR displays contextual instructions, while the app records training progress.

## Technical Implementation

### Document RAG
PDF text is extracted, divided into chunks, embedded, and indexed in FAISS. User questions retrieve relevant chunks that provide context for the language model's answer.

### Video RAG
Whisper-based transcription extracts spoken content with timestamps. Transcript segments are indexed for semantic retrieval and are the sole evidence for video SOP drafting. A video can be drafted before visual analysis runs. When the transcript lacks actionable instructions, the backend refuses to create a draft. See [the local video analysis guide](backend/MULTIMODAL_VIDEO.md) for the optional visual timeline.

### SOP Review
Generated procedures are stored as drafts. Reviewers can edit procedure details, tools, warnings, and steps before approving or rejecting them. Only approved procedures are exposed through the training library.

### Mobile and AR Integration
The Expo mobile app retrieves approved procedures from the backend. AR opens a browser-based MindAR experience that recognizes a compiled image target and displays the selected procedure's title, current instruction, and warning.

**Current limitation:** AR image tracking anchors instructional overlays to a recognized image; it does not independently verify whether a worker has physically completed an action. AI-generated procedures must be checked against the original source before operational use.

### Training records

Use **Overview → Training records** to find a save by trainee alias, SOP or record number. The dashboard shows the latest 100 saves and distinguishes earlier revisions using the procedure's last update time. The database keeps the recorded score and step counts. It does not keep a snapshot of each instruction or the previous title.

Both apps require all steps and a checked, correct quiz answer for completion. A partial save records progress but does not restore individual checkboxes on another device. The pilot trusts the client's reported quiz score and alias. Use it for practice, not certification.

## Project Structure

```text
SkillBridge-AR/
├── backend/              # FastAPI, RAG and application logic
├── web/                  # React dashboard
├── mobile/               # Expo training application
├── ar/                   # MindAR/A-Frame webpage and target files
├── docs/
│   └── screenshots/      # README screenshots
├── docker-compose.yml
├── .gitignore
└── README.md
```

## Setup and Execution

### Quick start with Docker Compose

Use Docker with the Compose plugin. From the repository root:

```bash
docker compose -f compose.selfhost.yml up --build --wait
docker compose -f compose.selfhost.yml exec ollama ollama pull qwen2.5:3b
```

Open **http://localhost:8080** and follow the [demo walkthrough](docs/demo/README.md). The text model is required for questions and SOP drafts. The first upload also downloads the embedding model. To try optional visual analysis, pull `qwen2.5vl:3b` in the Ollama container. Video transcription downloads Whisper on first use. Allow time, disk space, and internet access for initial image and model downloads. The default Ollama container runs without GPU configuration.

This pilot binds to your own computer. The API has no login, so keep it on loopback and use the sample data until access controls are in place. The stack uses separate volumes from the development database. See [self-hosting and backup instructions](docs/SELF_HOSTING.md) for operation and troubleshooting.

### Manual development setup

### Prerequisites
Python, Node.js/npm, Docker, Ollama, and Expo Go or a compatible Expo development environment. Install FFmpeg and FFprobe for visual video analysis.

### 1. Start PostgreSQL

From the project root:

```bash
docker compose up -d db
```

### 2. Start the backend

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp -n .env.example .env
python -m uvicorn app.main:app --env-file .env --reload --host 0.0.0.0 --port 8000
```

Start Ollama and install the models selected in `backend/.env`. The defaults are `qwen2.5:3b` for text generation and `qwen2.5vl:3b` for visual analysis. API documentation is at `http://localhost:8000/docs`.

### 3. Start the web dashboard

In a separate terminal:

```bash
cd web
npm install
npm run dev
```

### 4. Start the AR webpage

From the project root, in a separate terminal:

```bash
python3 -m http.server 8080
```

The AR page is available at `http://localhost:8080/ar/`, assuming the page is located in the `ar/` folder.

For physical-phone camera access, expose the AR server through HTTPS using your configured tunnel:

```bash
cloudflared tunnel --url http://localhost:8080
```

Set the current tunnel URL in the web and mobile environment configurations.

### 5. Start the mobile app

```bash
cd mobile
npm install
npx expo start --lan -c
```

Configure the mobile backend URL using your computer's LAN IP address, not `localhost`.

Keep environment variables in local `.env` files and do not commit secrets. Follow the project's `.env.example` files for the exact configuration names.

## Local checks

From `backend/`, activate the virtual environment and run the isolated test suite. The workflow tests use a temporary database and mocked model calls.

```bash
python -m pip install -r requirements-test.txt
python -m unittest discover -s tests
```

From `web/`, run `npm ci`, `npm test`, and `npm run build`.

GitHub Actions runs these checks, exports the Expo iOS and Android bundles, and smoke tests the self-hosted Docker stack on pushes and pull requests. The workflow can also be run manually from the Actions tab.

## API Endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| `POST` | `/api/documents/upload` | Upload and process a PDF |
| `POST` | `/api/videos/upload` | Upload and transcribe a video |
| `POST` | `/api/ask` | Ask questions about indexed knowledge |
| `GET` | `/api/sources` | Retrieve source records |
| `POST` | `/api/procedures/draft/{source_id}` | Generate a draft SOP |
| `GET` | `/api/procedures?status=draft` | Retrieve draft procedures |
| `PUT` | `/api/procedures/{id}` | Update a procedure |
| `POST` | `/api/procedures/{id}/review` | Approve or reject a procedure |
| `GET` | `/api/training/procedures` | Retrieve approved training procedures |
| `POST` | `/api/training/progress` | Save training progress |
| `GET` | `/api/training/progress` | Retrieve the latest 100 training saves |

For procedure updates, reviews and progress saves, send the procedure's `updated_at` value unchanged as `expected_updated_at`. A stale revision returns HTTP 409. Refresh and reopen the procedure before trying again. The field is optional for older clients.

See `http://localhost:8000/docs` for request formats and response schemas.

## License

SkillBridge's original source code and documentation are available under the [MIT License](LICENSE). Dependencies, model weights, trademarks, and third-party media retain their own terms. Uploading a document or recording does not grant anyone else a license to it.

