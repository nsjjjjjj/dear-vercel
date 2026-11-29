# Vercel과 Supabase 배포

## 데이터베이스

1. 전용 Supabase 프로젝트를 준비하고 SQL Editor에서 `schema.sql`을 실행합니다. 이 스키마는 `dear_app` 역할, 테이블과 RLS 정책을 생성합니다. 이미 데이터가 있는 프로젝트에 적용하기 전에는 기존 역할과 권한에 미칠 영향을 검토하세요.
2. `dear_app`에 별도의 강력한 로그인 비밀번호를 설정합니다. 비밀번호를 SQL 파일이나 저장소에 기록하지 마세요.
3. Supabase 프로젝트의 **Connect → Transaction pooler**에서 호스트와 포트 6543을 확인합니다. 공유 풀러 사용자 이름은 `dear_app.<project-ref>` 형식입니다. 호스트의 번호는 프로젝트마다 다르므로 Connect 화면의 값을 사용하세요.
4. `DATABASE_URL`에 위 사용자와 비밀번호, 호스트를 넣습니다. URL에 특수문자가 포함된 비밀번호는 URL 인코딩해야 합니다. 앱은 `lib/supabase-ca.pem`으로 서버 인증서와 호스트 이름을 검증합니다.

## Vercel

Vercel 프로젝트에 이 저장소를 연결하고 `.env.example`을 참고해 환경 변수를 설정합니다.

- `DATABASE_URL` — 앱 전용 풀러 연결 주소
- `GOOGLE_CLIENT_ID` — Google OAuth 웹 클라이언트 ID
- `ADMIN_EMAIL` — 관리자 권한을 부여할 Google 계정 이메일
- `GEMINI_API_KEY` — AI 제공자 API 키
- `APP_ORIGIN` — 공개 서비스 URL
- `APP_EXTRA_ORIGINS` — 추가로 허용할 출처, 필요한 경우에만 설정
- `ROUTE_STRATEGY`, `GEMINI_CHAT_MODELS`, `GEMINI_HELPER_MODELS` — 필요에 따라 모델 경로 설정

비밀번호와 API 키는 Vercel의 서버 전용 환경 변수로 보관합니다. Google Cloud Console의 OAuth 클라이언트 설정에서 배포 URL을 승인된 JavaScript 원본에 추가한 후 배포합니다.

배포 후 `/api/health`로 DB 연결을 확인하고 Google 로그인, 캐릭터 설정 저장, 대화 생성과 계정 분리를 테스트합니다. 무료 플랜의 한도와 휴면 정책 및 AI API 사용량은 각 제공자의 현재 정책에 따라 달라집니다.

## QR 코드

```sh
node make-qr.mjs https://<your-project>.vercel.app dear-qr
```
