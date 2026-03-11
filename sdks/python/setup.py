"""
DAT Platform Python SDK Setup
"""

from setuptools import setup, find_packages

with open("README.md", "r", encoding="utf-8") as fh:
    long_description = fh.read()

setup(
    name="datops-dat-sdk",
    version="1.0.0",
    author="DatOps, Inc.",
    author_email="sdk@datops.ai",
    description="Python SDK for the DAT Platform - Identity & Trust Layer for AI Agents",
    long_description=long_description,
    long_description_content_type="text/markdown",
    url="https://github.com/scloud57185/dat-framework",
    project_urls={
        "Bug Tracker": "https://github.com/scloud57185/dat-framework/issues",
        "Documentation": "https://www.datops.ai",
    },
    classifiers=[
        "Development Status :: 4 - Beta",
        "Intended Audience :: Developers",
        "License :: Other/Proprietary License",
        "Operating System :: OS Independent",
        "Programming Language :: Python :: 3",
        "Programming Language :: Python :: 3.8",
        "Programming Language :: Python :: 3.9",
        "Programming Language :: Python :: 3.10",
        "Programming Language :: Python :: 3.11",
        "Programming Language :: Python :: 3.12",
        "Topic :: Software Development :: Libraries :: Python Modules",
        "Topic :: Security",
        "Topic :: Internet :: WWW/HTTP",
    ],
    packages=find_packages(),
    python_requires=">=3.8",
    install_requires=[
        "requests>=2.28.0",
    ],
    extras_require={
        "dev": [
            "pytest>=7.0.0",
            "pytest-cov>=4.0.0",
            "pytest-asyncio>=0.21.0",
            "black>=23.0.0",
            "mypy>=1.0.0",
            "types-requests>=2.28.0",
        ],
        "async": [
            "aiohttp>=3.8.0",
        ],
    },
    keywords="dat, ai, agents, identity, trust, authentication, authorization, mcp, a2a",
)
