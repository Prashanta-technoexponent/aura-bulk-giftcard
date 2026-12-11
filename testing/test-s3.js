require('dotenv').config();

//=======V2
// const AWS = require('aws-sdk');

// new AWS.S3()
//   .putObject({ Bucket: process.env.BULK_ASSET_BUCKET, Key: 'bulk/test.txt', Body: 'hello' })
//   .promise()
//   .then(() => console.log('S3 upload OK'))
//   .catch((error) => console.error('S3 failed:', error.code, error.message));



//============V3
const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3');

const s3 = new S3Client({
  region: process.env.AWS_REGION // e.g. ap-southeast-2
});

(async () => {
  try {
    await s3.send(
      new PutObjectCommand({
        Bucket: process.env.BULK_ASSET_BUCKET,
        Key: 'bulk/test4.txt',
        Body: 'hello'
      })
    );

    console.log('S3 upload OK');
  } catch (error) {
    console.error('S3 failed:', error.name, error.message);
  }
})();