FROM python:3.11-slim
RUN pip install --no-cache-dir numpy==2.4.6 pandas==3.1.2 pyarrow==23.0.0
RUN useradd -m -u 1000 sandbox
USER 1000:1000
WORKDIR /work
