# Bundled tools

`llama-cvector-generator.exe` computes Mind Slider control vectors.

Official llama.cpp Windows releases are built with `GGML_BACKEND_DL=ON`, and llama.cpp only
builds `cvector-generator` when that option is off, so the official packages do not contain it.
This copy is built from the same llama.cpp sources (CPU only, AVX2, statically linked: it needs
only Windows system DLLs). NEXUS uses it when the installed engine has no generator.

Rebuild (Linux, mingw-w64):

    cmake -B build-win -DCMAKE_TOOLCHAIN_FILE=mingw.cmake -DCMAKE_BUILD_TYPE=Release \
      -DBUILD_SHARED_LIBS=OFF -DGGML_BACKEND_DL=OFF -DGGML_NATIVE=OFF -DGGML_AVX2=ON -DGGML_FMA=ON \
      -DGGML_F16C=ON -DGGML_OPENMP=OFF -DLLAMA_BUILD_TOOLS=ON -DLLAMA_BUILD_SERVER=OFF \
      -DCMAKE_C_FLAGS="-D_WIN32_WINNT=0x0A00 -include wincompat.h" -DCMAKE_CXX_FLAGS="-D_WIN32_WINNT=0x0A00" \
      -DCMAKE_EXE_LINKER_FLAGS="-static -static-libgcc -static-libstdc++"
    cmake --build build-win --target llama-cvector-generator

(`wincompat.h` declares THREAD_POWER_THROTTLING_STATE, missing from MinGW headers.)
