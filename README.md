# Trimly
<p align="center">
  <img src="main.png" width="700">
</p>
클로드 딸깍으로 만든 가벼운 동영상 자르기 프로그램

## 기능

- 빠른 영상 자르기
- 여러 구간 컷 편집
- 다양한 영상 및 오디오 형식 지원
- 화질 및 인코딩 설정
- GPU 인코딩 지원
- 오디오 트랙 선택
- Windows 탐색기 우클릭 메뉴 지원

## 설치

[최신 버전 다운로드](https://github.com/onliys/trimly/releases/latest)

Windows 10 / 11 (64-bit) 지원

## 직접 빌드하기

### 요구 사항

- Node.js 24 이상
- Rust (stable, MSVC)
- Visual Studio Build Tools
  - C++를 사용한 데스크톱 개발
  - Windows 10/11 SDK

### 빌드

```bash
# 의존성 설치 및 FFmpeg 다운로드
npm install

# 앱 및 설치 파일 빌드
npm run build
```

빌드 결과물은 `dist/` 폴더에 생성됩니다.

개발 모드로 실행하려면:

```bash
npm run build:native
npm run dev
```

## 라이선스

[ISC License](LICENSE) © 2026 Onliy

Trimly는 FFmpeg를 함께 배포합니다.
