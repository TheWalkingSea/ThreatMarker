var obj1 = {
  a: 1,
  b: 2
};
var obj2 = {
  x: 10,
  y: 20
};
var result = 0;

{
  {
    {
      {
        result = 11;
      }
      {
        result = 32;
      }
    }
  }
  {
    {
      {
        result = 44;
      }
      {
        result = 66;
      }
    }
  }
}

66;